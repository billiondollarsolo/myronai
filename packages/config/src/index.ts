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

  // Bounce/complaint feedback receivers (ADMIN_GAPS workstream B).
  FEEDBACK_INBOUND_TOKEN: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  SENDGRID_WEBHOOK_VERIFICATION_KEY: z.string().optional(),
  SOFT_BOUNCE_COOLDOWN_MINUTES: z.coerce.number().default(1440),
  // DKIM rotation grace period (days). Previous selector stays active until it elapses.
  DKIM_ROTATION_GRACE_DAYS: z.coerce.number().default(14),
  // SRS (Sender Rewriting Scheme) secret for envelope-from rewriting of forwarded mail.
  SRS_SECRET: z.string().optional(),
  SRS_BOUNCER_DOMAIN: z.string().optional(),

  DEFAULT_OUTBOUND_PROVIDER: z
    .enum(["resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare", "log"])
    .default("log"),
  DEFAULT_DOMAINS: z.string().default("mail.example.com"),
});

export type Env = z.infer<typeof schema>;

let _env: Env | null = null;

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
