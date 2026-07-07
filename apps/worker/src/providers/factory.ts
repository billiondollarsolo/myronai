import type { IOutboundProvider } from "./types.js";
import { ProviderError } from "./types.js";
import { LogProvider } from "./log.js";
import { ResendProvider } from "./resend.js";
import { PostmarkProvider } from "./postmark.js";
import { MailgunProvider } from "./mailgun.js";
import { SendGridProvider } from "./sendgrid.js";
import { BrevoProvider } from "./brevo.js";
import { SesProvider } from "./ses.js";
import { SmtpRelayProvider } from "./smtp-relay.js";
import { CloudflareEmailProvider } from "./cloudflare.js";

export type ProviderName =
  | "log"
  | "resend"
  | "postmark"
  | "mailgun"
  | "sendgrid"
  | "brevo"
  | "ses"
  | "smtp"
  | "cloudflare";

const _cache = new Map<string, IOutboundProvider>();

/**
 * Resolve a provider instance by name, reading credentials from the
 * environment. Instances are cached per-name so connection pools / HTTP
 * keep-alive are reused across jobs.
 */
export function getProvider(name: ProviderName): IOutboundProvider {
  const cached = _cache.get(name);
  if (cached) return cached;

  const provider = createProvider(name);
  _cache.set(name, provider);
  return provider;
}

/** Resolve a provider name from env with fallback to the configured default. */
export function resolveProviderName(configured?: string): ProviderName {
  const fromEnv = (configured ?? process.env.DEFAULT_OUTBOUND_PROVIDER ?? "log").toLowerCase();
  const valid: ProviderName[] = [
    "log",
    "resend",
    "postmark",
    "mailgun",
    "sendgrid",
    "brevo",
    "ses",
    "smtp",
    "cloudflare",
  ];
  return (valid as string[]).includes(fromEnv) ? (fromEnv as ProviderName) : "log";
}

function createProvider(name: ProviderName): IOutboundProvider {
  const g = process.env;
  switch (name) {
    case "log":
      return new LogProvider();

    case "resend":
      return new ResendProvider(g.RESEND_API_KEY ?? "");

    case "postmark":
      return new PostmarkProvider(g.POSTMARK_API_KEY ?? "");

    case "mailgun":
      return new MailgunProvider(
        g.MAILGUN_API_KEY ?? "",
        g.MAILGUN_DOMAIN ?? "",
        (g.MAILGUN_REGION as "us" | "eu") || "us",
      );

    case "sendgrid":
      return new SendGridProvider(g.SENDGRID_API_KEY ?? "");

    case "brevo":
      return new BrevoProvider(g.BREVO_API_KEY ?? "");

    case "ses":
      return new SesProvider({
        accessKeyId: g.SES_ACCESS_KEY_ID,
        secretAccessKey: g.SES_SECRET_ACCESS_KEY,
        region: g.SES_REGION ?? "us-east-1",
      });

    case "smtp":
      return new SmtpRelayProvider({
        host: g.SMTP_RELAY_HOST ?? "",
        port: g.SMTP_RELAY_PORT ? Number(g.SMTP_RELAY_PORT) : undefined,
        secure: g.SMTP_RELAY_SECURE ? g.SMTP_RELAY_SECURE === "true" : undefined,
        user: g.SMTP_RELAY_USER,
        pass: g.SMTP_RELAY_PASS,
        from: g.SMTP_RELAY_FROM,
      });

    case "cloudflare":
      return new CloudflareEmailProvider({
        proxyUrl: g.CLOUDFLARE_EMAIL_PROXY_URL ?? "",
        proxyToken: g.CLOUDFLARE_EMAIL_PROXY_TOKEN ?? "",
      });

    default:
      throw new ProviderError(`Unknown outbound provider: ${name}`);
  }
}
