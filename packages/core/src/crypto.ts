/**
 * At-rest encryption for sensitive secrets (currently DKIM private signing keys).
 *
 * Format is self-describing and versioned:
 *
 *   gcmv1:<base64 nonce>:<base64 ciphertext>:<base64 tag>
 *
 * AES-256-GCM with a random 96-bit nonce and the built-in authentication tag.
 *
 * OPT-IN + BACK-COMPAT (safety-critical): the key comes from the environment
 * variable DKIM_ENCRYPTION_KEY (a base64-encoded 32-byte / 256-bit key).
 *   - If DKIM_ENCRYPTION_KEY is UNSET, `encryptSecret` is a passthrough (returns
 *     plaintext), so enabling the feature is a no-op until an operator opts in.
 *   - `decryptSecret` ALWAYS tolerates both shapes: a "gcmv1:" value is decrypted
 *     (which requires the key — a clear error is thrown if it is missing), and any
 *     other value is treated as legacy plaintext and returned unchanged.
 *
 * This means turning the key on encrypts only NEW writes while existing plaintext
 * rows keep working — no backfill migration is required.
 *
 * The key is read from process.env at call time (not cached) so operators can
 * rotate it and tests can toggle it without a process restart.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Version tag / algorithm marker for the encrypted envelope. */
const GCM_PREFIX = "gcmv1";
/** AES-256 requires a 32-byte key. */
const KEY_BYTES = 32;
/** 96-bit nonce is the recommended size for GCM. */
const NONCE_BYTES = 12;

/**
 * Resolve the configured encryption key, or null when the feature is off.
 * Throws when a key is present but not a valid 32-byte base64 value.
 */
function loadKey(): Buffer | null {
  const raw = process.env.DKIM_ENCRYPTION_KEY;
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `DKIM_ENCRYPTION_KEY must be a base64-encoded ${KEY_BYTES}-byte key for AES-256-GCM ` +
        `(decoded ${key.length} bytes). Generate one with: openssl rand -base64 32`,
    );
  }
  return key;
}

/** True when the stored value is one of our encrypted envelopes. */
export function isEncryptedSecret(stored: string): boolean {
  return typeof stored === "string" && stored.startsWith(`${GCM_PREFIX}:`);
}

/**
 * Encrypt a secret for at-rest storage. When no DKIM_ENCRYPTION_KEY is set this
 * is a passthrough (returns the plaintext unchanged) so behavior is identical to
 * having no encryption at all.
 */
export function encryptSecret(plaintext: string): string {
  const key = loadKey();
  if (!key) return plaintext; // opt-in: no key → passthrough
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    GCM_PREFIX,
    nonce.toString("base64"),
    ciphertext.toString("base64"),
    tag.toString("base64"),
  ].join(":");
}

/**
 * Decrypt a stored secret. Legacy plaintext (no "gcmv1:" prefix) is returned
 * unchanged so existing rows keep working. An encrypted value requires the key;
 * a clear error is thrown when it is missing or the envelope is malformed.
 */
export function decryptSecret(stored: string): string {
  if (!isEncryptedSecret(stored)) return stored; // legacy plaintext passthrough
  const key = loadKey();
  if (!key) {
    throw new Error(
      "DKIM_ENCRYPTION_KEY is required to decrypt an encrypted DKIM key but is not set. " +
        "Set it to the base64 key used to encrypt the value.",
    );
  }
  const parts = stored.split(":");
  if (parts.length !== 4) {
    throw new Error("Malformed encrypted secret: expected gcmv1:<nonce>:<ciphertext>:<tag>");
  }
  const nonce = Buffer.from(parts[1]!, "base64");
  const ciphertext = Buffer.from(parts[2]!, "base64");
  const tag = Buffer.from(parts[3]!, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
