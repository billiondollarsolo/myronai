import { config as loadEnv } from "dotenv";
import { z } from "zod";

loadEnv();

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().default(9554),
  API_URL: z.string().url().default("http://localhost:9554"),
  WEB_URL: z.string().url().default("http://localhost:9556"),
  SMTP_HOST: z.string().default("0.0.0.0"),
  SMTP_PORT: z.coerce.number().default(9555),
  // Optional inbound STARTTLS (PEM file paths). When both are set, the SMTP
  // daemon advertises STARTTLS instead of disabling it. Max concurrent
  // connections caps abusive clients.
  SMTP_TLS_CERT_PATH: z.string().optional(),
  SMTP_TLS_KEY_PATH: z.string().optional(),
  SMTP_MAX_CONNECTIONS: z.coerce.number().default(50),

  DATABASE_URL: z.string(),
  REDIS_URL: z.string().default("redis://localhost:6379"),

  S3_ENDPOINT: z.string().default("http://localhost:9000"),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default("myronai"),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),

  BETTER_AUTH_SECRET: z.string().min(16, "BETTER_AUTH_SECRET must be set (>=16 chars)"),
  // Additional production hardening is enforced post-parse in env(): the known
  // placeholder is rejected and the minimum length is raised to 32 chars.
  BETTER_AUTH_URL: z.string().url().default("http://localhost:8787"),

  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  SES_REGION: z.string().default("us-east-1"),
  SES_ACCESS_KEY_ID: z.string().optional(),
  SES_SECRET_ACCESS_KEY: z.string().optional(),
  POSTMARK_API_KEY: z.string().optional(),
  MAILGUN_API_KEY: z.string().optional(),
  MAILGUN_DOMAIN: z.string().optional(),
  MAILGUN_REGION: z.enum(["us", "eu"]).default("us"),
  SENDGRID_API_KEY: z.string().optional(),
  BREVO_API_KEY: z.string().optional(),
  SMTP_RELAY_HOST: z.string().optional(),
  SMTP_RELAY_PORT: z.coerce.number().optional(),
  SMTP_RELAY_SECURE: z.string().optional(),
  SMTP_RELAY_USER: z.string().optional(),
  SMTP_RELAY_PASS: z.string().optional(),
  SMTP_RELAY_FROM: z.string().optional(),
  CLOUDFLARE_EMAIL_PROXY_URL: z.string().optional(),
  CLOUDFLARE_EMAIL_PROXY_TOKEN: z.string().optional(),

  // Inbound spam/virus scanning. SPAM_SCANNERS is a comma-separated, ordered
  // list (e.g. "rspamd"); empty means none (auth only). Read directly by the
  // worker's scanner registry — declared here for validation + documentation.
  SPAM_SCANNERS: z.string().optional(),
  // When true, reject-class scanners (clamav) that throw fail closed (quarantine)
  // instead of delivering unscanned mail. Default off preserves historical behavior.
  SPAM_SCANNER_FAIL_CLOSED: z
    .string()
    .default("false")
    .transform((v) => v.trim().toLowerCase() === "true" || v.trim() === "1"),
  RSPAMD_URL: z.string().optional(),
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().optional(),

  // DNSBL cheap-gate scanner (spam plan Phase 3). Enable by adding "dnsbl" to
  // SPAM_SCANNERS; SPAM_DNSBLS is a comma-separated list of DNSBL zones to query
  // against the reversed connecting IP (e.g. "zen.spamhaus.org,bl.spamcop.net").
  // Read directly by the worker's scanner registry. Empty → the scanner is
  // skipped (nothing to query).
  SPAM_DNSBLS: z.string().optional(),

  // LLM second-stage classifier (spam plan Phase 5). A hard off-switch plus cost
  // guards; the scanner only calls the model when SPAM_LLM_ENABLED is true and an
  // ANTHROPIC_API_KEY is set. Enable by adding "llm" to SPAM_SCANNERS AND setting
  // SPAM_LLM_ENABLED=true. Read by the worker's llm scanner.
  //   ENABLED        — master gate; false means the scanner is always a no-op.
  //   MODEL          — Anthropic model id (defaults to the latest Claude).
  //   DAILY_CAP      — max LLM invocations per UTC day (in-process), then no-op.
  //   UNCERTAIN_MIN/ — composite-score band the LLM is meant to arbitrate. Wired
  //   UNCERTAIN_MAX    for the follow-up that gates on the live composite score;
  //                    today the scanner self-gates (see llm.ts). MAX must be > MIN.
  // NB: env values are strings, so z.coerce.boolean() would turn the literal
  // "false" into `true` (any non-empty string is truthy), defeating the
  // off-switch. Parse explicitly so SPAM_LLM_ENABLED=false really disables it.
  SPAM_LLM_ENABLED: z.string().default("false").transform((v) => v.trim().toLowerCase() === "true"),
  SPAM_LLM_MODEL: z.string().default("claude-opus-4-8"),
  SPAM_LLM_DAILY_CAP: z.coerce.number().default(200),
  SPAM_LLM_UNCERTAIN_MIN: z.coerce.number().default(3),
  SPAM_LLM_UNCERTAIN_MAX: z.coerce.number().default(10),

  // Embedding-based spam classifier (spam plan Phase 4). Enable by adding
  // "embedding" to SPAM_SCANNERS; requires an embeddings provider
  // (OPENAI_API_KEY / EMBEDDINGS_BASE_URL) and a labeled corpus in
  // message_embeddings. Read directly by the worker's embedding scanner.
  //   THRESHOLD    — cosine-margin (sim-to-spam minus sim-to-ham) above which a
  //                  message is flagged spam. Small positive default; tune per corpus.
  //   MIN_SAMPLES  — cold-start floor: need at least this many spam AND ham
  //                  embeddings before the classifier decides anything.
  //   CACHE_TTL_MS — how long org centroids are cached in-memory before recompute.
  SPAM_EMBEDDING_THRESHOLD: z.coerce.number().default(0.05),
  SPAM_EMBEDDING_MIN_SAMPLES: z.coerce.number().default(20),
  SPAM_EMBEDDING_CACHE_TTL_MS: z.coerce.number().default(600_000),

  // Bounce/complaint feedback receivers (ADMIN_GAPS workstream B).
  FEEDBACK_INBOUND_TOKEN: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  SENDGRID_WEBHOOK_VERIFICATION_KEY: z.string().optional(),
  // Postmark does not sign webhook bodies — protect the receiver with HTTP Basic
  // Auth. Set to the expected "username:password" (as embedded in the Postmark
  // webhook URL). Unset → the Postmark receiver stays token-only (back-compat).
  POSTMARK_WEBHOOK_SECRET: z.string().optional(),
  // Shared secret for verifying Brevo webhooks (hex HMAC-SHA256 over the raw
  // body, sent in x-brevo-signature / x-mailin-signature). Unset → the Brevo
  // receiver stays token-only (back-compat).
  BREVO_WEBHOOK_SECRET: z.string().optional(),
  SOFT_BOUNCE_COOLDOWN_MINUTES: z.coerce.number().default(1440),
  // DKIM rotation grace period (days). Previous selector stays active until it elapses.
  DKIM_ROTATION_GRACE_DAYS: z.coerce.number().default(14),
  // At-rest encryption for DKIM private signing keys (audit #4, Phase 2). A
  // base64-encoded 32-byte key for AES-256-GCM (generate: `openssl rand -base64 32`).
  // OPT-IN + BACK-COMPAT: when UNSET, private keys are stored as today (plaintext)
  // and existing rows keep working. When set, NEW writes are encrypted while legacy
  // plaintext rows still decrypt transparently — no backfill migration required.
  // Read directly by packages/core/src/crypto.ts at call time; declared here for
  // validation + documentation.
  DKIM_ENCRYPTION_KEY: z.string().optional(),
  // SRS (Sender Rewriting Scheme) secret for envelope-from rewriting of forwarded mail.
  SRS_SECRET: z.string().optional(),
  SRS_BOUNCER_DOMAIN: z.string().optional(),

  DEFAULT_OUTBOUND_PROVIDER: z
    .enum(["resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare", "log"])
    .default("log"),
  DEFAULT_DOMAINS: z.string().default("mail.example.com"),
});

export type Env = z.infer<typeof schema>;

/** The default placeholder shipped in .env.example — never safe to run with. */
const PLACEHOLDER_AUTH_SECRET = "change-me-to-a-long-random-string";
/** Production floor for BETTER_AUTH_SECRET length (bytes of entropy, roughly). */
const MIN_PROD_AUTH_SECRET_LENGTH = 32;

let _env: Env | null = null;
let _warnedWeakSecret = false;

/**
 * Enforce that BETTER_AUTH_SECRET is a real secret. In production a weak secret
 * (missing, placeholder, or too short) is fatal — the process refuses to start.
 * In development/test we stay permissive but warn once so the message is not lost
 * in noise.
 */
function assertAuthSecret(env: Env): void {
  const secret = env.BETTER_AUTH_SECRET;
  const isPlaceholder = secret === PLACEHOLDER_AUTH_SECRET;
  const isTooShort = secret.length < MIN_PROD_AUTH_SECRET_LENGTH;
  if (!isPlaceholder && !isTooShort) return;

  if (env.NODE_ENV === "production") {
    const reason = isPlaceholder
      ? "it is still set to the default placeholder"
      : `it must be at least ${MIN_PROD_AUTH_SECRET_LENGTH} characters (got ${secret.length})`;
    throw new Error(
      `Invalid environment configuration:\n` +
        `  BETTER_AUTH_SECRET: ${reason}.\n` +
        `  Generate a strong secret and set it before starting in production:\n` +
        `    openssl rand -base64 48`,
    );
  }

  if (!_warnedWeakSecret) {
    _warnedWeakSecret = true;
    const reason = isPlaceholder
      ? "the default placeholder"
      : `only ${secret.length} chars (< ${MIN_PROD_AUTH_SECRET_LENGTH})`;
    console.warn(
      `[config] BETTER_AUTH_SECRET is ${reason}. This is fine for local dev but ` +
        `WILL refuse to start in production. Generate one with: openssl rand -base64 48`,
    );
  }
}

/** Parsed & validated environment. Throws on missing required vars. */
export function env(): Env {
  if (_env) return _env;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const errors = parsed.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${errors}`);
  }
  assertAuthSecret(parsed.data);
  _env = parsed.data;
  return _env;
}

/** True when running in production. */
export function isProd(): boolean {
  return env().NODE_ENV === "production";
}

/** A Crockford-base32-ish random id (KSUID-style timestamp prefix optional). */
export function randomId(prefix = ""): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return prefix ? `${prefix}_${hex}` : hex;
}

/** Random API-key secret with a display prefix. */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  const body = randomId();
  const key = `myronai_live_${body}`;
  const prefix = `${key.slice(0, 14)}…`;
  // SHA-256 hash for at-rest storage
  const hash = hashString(key);
  return { key, prefix, hash };
}

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** SHA-256 hex of a string. */
export function hashString(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Constant-time string compare (for tokens/secrets). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Random hex token (webhook secrets, session tokens). */
export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString("hex");
}
