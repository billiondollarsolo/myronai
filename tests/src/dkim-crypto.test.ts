/**
 * AUDIT #4 (Phase 2): DKIM private-key encryption at rest.
 *
 * encryptSecret/decryptSecret live in packages/core/src/crypto.ts. Imported via a
 * computed specifier so tsc's rootDir is not violated (same convention as
 * audit-fixes.test.ts) and tsx runs the real .ts with no build step.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CRYPTO_SPEC = path.join(root, "packages/core/src/crypto.ts");

// A valid AES-256 key is 32 bytes, delivered base64-encoded.
const KEY_B64 = randomBytes(32).toString("base64");

describe("audit #4 DKIM key encryption at rest (crypto.ts)", () => {
  test("(a) with a key set: encrypt → decrypt round-trips, ciphertext differs, gcmv1 prefix", async () => {
    const prev = process.env.DKIM_ENCRYPTION_KEY;
    process.env.DKIM_ENCRYPTION_KEY = KEY_B64;
    try {
      const { encryptSecret, decryptSecret } = await import(CRYPTO_SPEC);
      const plaintext =
        "-----BEGIN PRIVATE KEY-----\nMIIBVAIBADANBgkq...secret...\n-----END PRIVATE KEY-----";
      const enc = encryptSecret(plaintext);
      assert.notEqual(enc, plaintext, "ciphertext must not equal plaintext");
      assert.ok(enc.startsWith("gcmv1:"), `expected gcmv1: prefix, got ${enc.slice(0, 12)}`);
      assert.equal(decryptSecret(enc), plaintext, "decrypt must round-trip to the original");
      // Nonce is random → two encryptions of the same plaintext differ.
      assert.notEqual(encryptSecret(plaintext), encryptSecret(plaintext));
    } finally {
      if (prev === undefined) delete process.env.DKIM_ENCRYPTION_KEY;
      else process.env.DKIM_ENCRYPTION_KEY = prev;
    }
  });

  test("(b) decryptSecret on a legacy plaintext value returns it unchanged", async () => {
    const { decryptSecret } = await import(CRYPTO_SPEC);
    const legacy = "-----BEGIN PRIVATE KEY-----\nLEGACY-PLAINTEXT\n-----END PRIVATE KEY-----";
    // Works whether or not a key is configured — legacy rows lack the prefix.
    const prev = process.env.DKIM_ENCRYPTION_KEY;
    process.env.DKIM_ENCRYPTION_KEY = KEY_B64;
    try {
      assert.equal(decryptSecret(legacy), legacy);
    } finally {
      if (prev === undefined) delete process.env.DKIM_ENCRYPTION_KEY;
      else process.env.DKIM_ENCRYPTION_KEY = prev;
    }
  });

  test("(c) with NO key set: encryptSecret is a passthrough (identical to today)", async () => {
    const prev = process.env.DKIM_ENCRYPTION_KEY;
    delete process.env.DKIM_ENCRYPTION_KEY;
    try {
      const { encryptSecret, decryptSecret } = await import(CRYPTO_SPEC);
      const plaintext = "plaintext-key-material";
      assert.equal(encryptSecret(plaintext), plaintext, "no key → passthrough");
      // decrypt still tolerates plaintext.
      assert.equal(decryptSecret(plaintext), plaintext);
    } finally {
      if (prev === undefined) delete process.env.DKIM_ENCRYPTION_KEY;
      else process.env.DKIM_ENCRYPTION_KEY = prev;
    }
  });

  test("decryptSecret throws a clear error when ciphertext present but key missing", async () => {
    // Build a ciphertext with the key, then attempt decrypt without it.
    const prev = process.env.DKIM_ENCRYPTION_KEY;
    process.env.DKIM_ENCRYPTION_KEY = KEY_B64;
    let enc: string;
    try {
      const { encryptSecret } = await import(CRYPTO_SPEC);
      enc = encryptSecret("needs-the-key");
    } finally {
      if (prev === undefined) delete process.env.DKIM_ENCRYPTION_KEY;
      else process.env.DKIM_ENCRYPTION_KEY = prev;
    }
    const had = process.env.DKIM_ENCRYPTION_KEY;
    delete process.env.DKIM_ENCRYPTION_KEY;
    try {
      const { decryptSecret } = await import(CRYPTO_SPEC);
      assert.throws(() => decryptSecret(enc), /DKIM_ENCRYPTION_KEY/);
    } finally {
      if (had !== undefined) process.env.DKIM_ENCRYPTION_KEY = had;
    }
  });
});
