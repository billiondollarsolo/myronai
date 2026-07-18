import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { createHmac, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import { db, schema } from "@myronai/db";
import { processFeedback, type SuppressionReason } from "@myronai/core";
import { enqueue, QUEUES } from "@myronai/queue";

/**
 * Provider bounce / complaint feedback receivers.
 *
 * Mounted at /internal/feedback/<provider> (unauthenticated; validated by
 * provider-specific signatures or a shared FEEDBACK_INBOUND_TOKEN).
 *
 * On a valid bounce/complaint:
 *   1. recordFeedback() marks the message + records a suppression
 *   2. Emits message.bounced / message.complained webhook event
 *
 * Supported: ses (SNS), resend, postmark, sendgrid, mailgun, brevo.
 */
export const feedback = new Hono();

const INBOUND_TOKEN = process.env.FEEDBACK_INBOUND_TOKEN ?? "";

// ── shared helpers ─────────────────────────────────────────────────────────

/**
 * Pure token check (exported for unit tests). Fail-closed when expected is empty.
 * Uses timing-safe compare; rejects length mismatch without throwing.
 */
export function verifyInboundToken(
  presented: string | undefined | null,
  expected: string = INBOUND_TOKEN,
): boolean {
  if (!expected) return false;
  if (!presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Require the shared inbound token from Authorization / x-inbound-token header.
 * Query-string tokens are rejected (they leak to proxy/access logs).
 */
function requireToken(c: Context): boolean {
  const headerAuth = c.req.header("authorization") ?? "";
  const bearer = headerAuth.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const t = bearer || c.req.header("x-inbound-token");
  return verifyInboundToken(t, INBOUND_TOKEN);
}

/**
 * Resolve the org that owns a domain. Correct for both single- and multi-org:
 * look the domain up in the `domains` table. Falls back to the sole org when
 * the domain isn't registered (e.g. the default sending domain) or wasn't
 * provided.
 */
async function resolveOrgByDomain(domainName?: string): Promise<string | null> {
  if (domainName) {
    const match = await db
      .select({ org_id: schema.domains.org_id })
      .from(schema.domains)
      .where(eq(schema.domains.name, domainName.toLowerCase()))
      .limit(1);
    if (match[0]) return match[0].org_id;
  }
  const rows = await db.select({ id: schema.orgs.id }).from(schema.orgs).limit(1);
  return rows[0]?.id ?? null;
}

async function emitWebhook(orgId: string, event: string, payload: Record<string, unknown>, inboxId: string | null) {
  await enqueue(QUEUES.webhooks, { org_id: orgId, event, payload, inbox_id: inboxId }).catch(() => {});
}

// ── Resend ──────────────────────────────────────────────────────────────────
// Header: resend-signature = <timestamp>.<hmac-sha256>
// Fail-closed: RESEND_WEBHOOK_SECRET is required.
feedback.post("/internal/feedback/resend", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const raw = await c.req.text();
  const sig = c.req.header("resend-signature") ?? "";
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET ?? "";
  if (!webhookSecret) return c.json({ error: "signing secret not configured" }, 401);
  const [tsPart, hashPart] = sig.split(".");
  if (!tsPart || !hashPart) return c.json({ error: "bad signature" }, 401);
  const expected = createHmac("sha256", webhookSecret).update(`${tsPart}.${raw}`).digest("hex");
  const a = Buffer.from(hashPart);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: "bad signature" }, 401);
  const evt = JSON.parse(raw) as { type?: string; data?: { email?: string; message_id?: string; bounce_type?: string } };
  await applyFeedbackFromEvent(c.req.path, evt.type ?? "", evt.data ?? {});
  return c.json({ ok: true });
});

// ── Postmark ────────────────────────────────────────────────────────────────
// Postmark does NOT sign webhook bodies (there is no HMAC / shared-secret
// signature). The provider's own guidance is to protect the receiver URL with
// HTTP Basic Auth (https://user:pass@host/…) and/or IP allow-listing. So when
// POSTMARK_WEBHOOK_SECRET ("username:password") is configured we enforce Basic
// Auth fail-closed; when it is unset we fall back to the shared token only
// (a one-time startup warning notes the receiver is token-only).
//
// NB: Basic Auth arrives in the same Authorization header as the shared token,
// but requireToken() only recognises the "Bearer" scheme (or x-inbound-token),
// so the two mechanisms do not collide.
feedback.post("/internal/feedback/postmark", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const basicSecret = process.env.POSTMARK_WEBHOOK_SECRET ?? "";
  if (basicSecret && !verifyPostmarkBasicAuth(c.req.header("authorization"), basicSecret)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  const evt = await c.req.json().catch(() => null);
  if (!evt) return c.json({ error: "bad json" }, 400);
  await applyFeedbackFromEvent(c.req.path, evt.Type ?? evt.type ?? "", {
    email: evt.Email ?? evt.email,
    message_id: evt.MessageID ?? evt.message_id,
    bounce_type: evt.Type === "SpamComplaint" ? "complaint" : evt.BouncedAt ? "bounce" : undefined,
  });
  return c.json({ ok: true });
});

// ── SendGrid ────────────────────────────────────────────────────────────────
// Fail-closed: SENDGRID_WEBHOOK_VERIFICATION_KEY is required.
feedback.post("/internal/feedback/sendgrid", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const verificationKey = process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY ?? "";
  const raw = await c.req.text();
  if (!verificationKey) return c.json({ error: "signing secret not configured" }, 401);
  const sig = c.req.header("x-twilio-email-event-webhook-signature") ?? "";
  const ts = c.req.header("x-twilio-email-event-webhook-timestamp") ?? "";
  if (!sigVerifySendgrid(verificationKey, ts, raw, sig)) return c.json({ error: "bad signature" }, 401);
  const evts = JSON.parse(raw) as { event?: string; email?: string; sg_message_id?: string; type?: string }[];
  for (const e of evts) {
    await applyFeedbackFromEvent(c.req.path, e.event ?? e.type ?? "", {
      email: e.email,
      message_id: e.sg_message_id,
      bounce_type: e.event === "spamreport" ? "complaint" : "bounce",
    });
  }
  return c.json({ ok: true });
});

// ── Mailgun ─────────────────────────────────────────────────────────────────
// Fail-closed: MAILGUN_API_KEY is required for signature verification.
feedback.post("/internal/feedback/mailgun", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const form = await c.req.parseBody();
  const sig = String(form["signature"] ?? "");
  const token = String(form["token"] ?? "");
  const ts = String(form["timestamp"] ?? "");
  const apiKey = process.env.MAILGUN_API_KEY ?? "";
  if (!apiKey) return c.json({ error: "signing secret not configured" }, 401);
  if (!token) return c.json({ error: "bad signature" }, 401);
  const expected = createHmac("sha256", apiKey).update(ts + token).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: "bad signature" }, 401);
  const eventType = String(form["event"] ?? "");
  await applyFeedbackFromEvent(c.req.path, eventType, {
    email: String(form["recipient"] ?? ""),
    message_id: String(form["Message-Id"] ?? ""),
    bounce_type: eventType === "complained" ? "complaint" : "bounced",
  });
  return c.json({ ok: true });
});

// ── Brevo ───────────────────────────────────────────────────────────────────
// Header: x-brevo-signature (legacy: x-mailin-signature) = hex HMAC-SHA256 over
// the raw request body, keyed with the shared BREVO_WEBHOOK_SECRET. When the
// secret is configured we verify fail-closed; when it is unset we fall back to
// the shared token only (a one-time startup warning notes the receiver is
// token-only).
feedback.post("/internal/feedback/brevo", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const raw = await c.req.text();
  const brevoSecret = process.env.BREVO_WEBHOOK_SECRET ?? "";
  if (brevoSecret) {
    const sig = c.req.header("x-brevo-signature") ?? c.req.header("x-mailin-signature") ?? "";
    if (!verifyBrevoSignature(brevoSecret, raw, sig)) return c.json({ error: "bad signature" }, 401);
  }
  let evt: { event?: string; email?: string; messageId?: string } | null;
  try {
    evt = raw ? JSON.parse(raw) : null;
  } catch {
    evt = null;
  }
  if (!evt) return c.json({ error: "bad json" }, 400);
  await applyFeedbackFromEvent(c.req.path, evt.event ?? "", {
    email: evt.email,
    message_id: evt.messageId,
    bounce_type: evt.event === "spam" ? "complaint" : "bounce",
  });
  return c.json({ ok: true });
});

// ── AWS SES (via SNS) ───────────────────────────────────────────────────────
// Fail-closed SNS signature check: SigningCertURL must be amazonaws.com HTTPS,
// and the RSA-SHA1 signature over the canonical SNS fields must verify.
feedback.post("/internal/feedback/ses", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const raw = await c.req.text();
  let notification: Record<string, unknown>;
  try {
    notification = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return c.json({ error: "bad json" }, 400);
  }

  const sigOk = await verifySnsSignature(notification).catch(() => false);
  if (!sigOk) return c.json({ error: "bad sns signature" }, 401);

  // Auto-confirm SNS subscriptions only after signature verification.
  if (notification.Type === "SubscriptionConfirmation" && typeof notification.SubscribeURL === "string") {
    if (/^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//i.test(notification.SubscribeURL)) {
      try {
        await fetch(notification.SubscribeURL);
      } catch {
        /* ignore */
      }
    }
    return c.json({ ok: true, confirmed: true });
  }

  if (notification.Type === "Notification" && notification.Message) {
    const msg =
      typeof notification.Message === "string"
        ? (JSON.parse(notification.Message) as Record<string, unknown>)
        : (notification.Message as Record<string, unknown>);
    const notificationType = msg.notificationType as string | undefined;
    if (notificationType === "Bounce" || notificationType === "Complaint") {
      const payload = msg[notificationType] as
        | { bouncedRecipients?: { emailAddress?: string; diagnosticCode?: string }[]; complainedRecipients?: { emailAddress?: string }[]; bounceType?: string }
        | undefined;
      const mail = msg.mail as { messageId?: string } | undefined;
      const recipients =
        payload?.bouncedRecipients ?? payload?.complainedRecipients ?? [];
      for (const r of recipients) {
        await applyFeedbackFromEvent(c.req.path, notificationType.toLowerCase(), {
          email: r.emailAddress,
          message_id: mail?.messageId,
          bounce_type: (payload as { bounceType?: string } | undefined)?.bounceType,
          diagnostic_code: (r as { diagnosticCode?: string }).diagnosticCode,
        });
      }
    }
  }
  return c.json({ ok: true });
});

/**
 * Map provider event type + bounce_type to a suppression reason.
 * Exported for unit tests — SES emits "Transient"/"Permanent" (capitalized).
 */
export function classifyFeedbackReason(
  sourcePath: string,
  eventTypeRaw: string,
  bounce_type?: string | null,
): SuppressionReason | null {
  const eventType = eventTypeRaw.toLowerCase();
  if (eventType.includes("bounce") || eventType === "bounced" || (sourcePath.endsWith("/ses") && eventType === "bounce")) {
    const bt = (bounce_type ?? "").toLowerCase();
    return bt === "transient" ? "soft_bounce" : "hard_bounce";
  }
  if (eventType.includes("complain") || eventType === "complaint" || eventType === "spam" || eventType === "spamreport") {
    return "complaint";
  }
  return null;
}

// ── shared: map provider event → recordFeedback ────────────────────────────
async function applyFeedbackFromEvent(
  sourcePath: string,
  eventTypeRaw: string,
  data: { email?: string; message_id?: string; bounce_type?: string; diagnostic_code?: string },
) {
  const reason = classifyFeedbackReason(sourcePath, eventTypeRaw, data.bounce_type);
  if (!reason || !data.email) return;

  // Prefer provider-message attribution (multi-org safe). Fall back to domain
  // of the recipient only when provider id is unknown — never resolveOrgByDomain("").
  const recipientDomain = data.email.includes("@") ? data.email.split("@")[1] : undefined;
  let orgId = (await resolveOrgByDomain(recipientDomain)) ?? null;
  // Temporary placeholder org for processFeedback to re-resolve via provider id.
  if (!orgId) {
    const first = await db.select({ id: schema.orgs.id }).from(schema.orgs).limit(1);
    orgId = first[0]?.id ?? null;
  }
  if (!orgId) {
    console.warn("[feedback] no org resolved — skipping", { sourcePath, eventType: eventTypeRaw });
    return;
  }

  const provider = sourcePath.split("/").pop() ?? "unknown";
  let messageId: string | null = null;
  try {
    const r = await processFeedback({
      org_id: orgId,
      recipient_email: data.email,
      reason,
      provider,
      provider_message_id: data.message_id ?? null,
      bounce_type: data.bounce_type ?? null,
      diagnostic_code: data.diagnostic_code ?? null,
    });
    messageId = r.message_id;
    orgId = r.org_id; // processFeedback may re-attribute to the message's org
    console.log(`[feedback] processed ${reason} for ${data.email} (org=${orgId}, msg=${messageId})`);
  } catch (e) {
    console.error("[feedback] processFeedback failed:", e instanceof Error ? e.message : e);
  }

  const webhookEvent = reason === "complaint" ? "message.complained" : "message.bounced";
  await emitWebhook(orgId, webhookEvent, {
    message_id: messageId,
    recipient: data.email,
    reason,
    provider,
    bounce_type: data.bounce_type ?? null,
  }, null);
}

// ── Postmark Basic-Auth verification (Postmark does not sign bodies) ──────────
/**
 * Verify HTTP Basic-Auth credentials against the configured "username:password"
 * secret. Exported for unit tests. Fail-closed when `expectedCreds` is empty.
 * Timing-safe compare; never throws on malformed input.
 */
export function verifyPostmarkBasicAuth(
  authHeader: string | undefined | null,
  expectedCreds: string,
): boolean {
  if (!expectedCreds) return false;
  const m = (authHeader ?? "").match(/^Basic\s+(.+)$/i);
  if (!m) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(m[1].trim(), "base64").toString("utf8");
  } catch {
    return false;
  }
  const a = Buffer.from(decoded);
  const b = Buffer.from(expectedCreds);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ── Brevo HMAC verification ──────────────────────────────────────────────────
/**
 * Verify a Brevo webhook: hex HMAC-SHA256 over the raw body keyed with the
 * shared secret. Exported for unit tests. Fail-closed when `secret` or the
 * presented signature is empty; timing-safe compare; never throws.
 */
export function verifyBrevoSignature(
  secret: string,
  rawBody: string,
  presentedHex: string,
): boolean {
  if (!secret || !presentedHex) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(presentedHex);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ── SendGrid ECDSA verification (ESM-safe: top-level node:crypto imports) ──
/** Exported for unit tests — never uses require() (breaks under "type":"module"). */
export function sigVerifySendgrid(
  publicKeyPem: string,
  timestamp: string,
  payload: string,
  signatureB64: string,
): boolean {
  try {
    // SendGrid/Twilio signs "<timestamp><payload>" with ECDSA P-256, base64 sig.
    const pub = createPublicKey(publicKeyPem);
    const sig = Buffer.from(signatureB64, "base64");
    return verify("sha256", Buffer.from(timestamp + payload), pub, sig);
  } catch {
    return false;
  }
}

/**
 * Verify an SNS message signature.
 * SigningCertURL must be https://sns.<region>.amazonaws.com/...
 * SignatureVersion 1 → RSA-SHA1; SignatureVersion 2 → RSA-SHA256.
 */
export async function verifySnsSignature(notification: Record<string, unknown>): Promise<boolean> {
  const certUrl = String(notification.SigningCertURL ?? notification.SigningCertUrl ?? "");
  if (!/^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//i.test(certUrl)) return false;
  const signature = String(notification.Signature ?? "");
  if (!signature) return false;

  const type = String(notification.Type ?? "");
  // Canonical string: Name\nValue\n for each field, in documented order.
  const fields =
    type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation"
      ? ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"]
      : ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"];
  let canonical = "";
  for (const f of fields) {
    if (notification[f] === undefined || notification[f] === null) continue;
    canonical += `${f}\n${String(notification[f])}\n`;
  }

  // SignatureVersion 2 uses SHA256; v1 (default) uses SHA1.
  const sigVersion = String(notification.SignatureVersion ?? "1");
  const algo = sigVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";

  try {
    const { createPublicKey, createVerify, X509Certificate } = await import("node:crypto");
    const certPem = await fetch(certUrl, { signal: AbortSignal.timeout(5_000) }).then((r) => {
      if (!r.ok) throw new Error(`cert fetch ${r.status}`);
      return r.text();
    });
    // Prefer X509Certificate when available; fall back to createPublicKey(pem).
    let key;
    try {
      key = new X509Certificate(certPem).publicKey;
    } catch {
      key = createPublicKey(certPem);
    }
    const verifier = createVerify(algo);
    verifier.update(canonical);
    return verifier.verify(key, Buffer.from(signature, "base64"));
  } catch (e) {
    console.warn("[feedback] SNS signature verify failed:", e instanceof Error ? e.message : e);
    return false;
  }
}

// Startup warnings for receivers missing signing secrets (fail-closed at request time).
for (const [name, val] of [
  ["RESEND_WEBHOOK_SECRET", process.env.RESEND_WEBHOOK_SECRET],
  ["SENDGRID_WEBHOOK_VERIFICATION_KEY", process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY],
  ["MAILGUN_API_KEY", process.env.MAILGUN_API_KEY],
  ["FEEDBACK_INBOUND_TOKEN", process.env.FEEDBACK_INBOUND_TOKEN],
] as const) {
  if (!val) console.warn(`[feedback] WARNING: ${name} is not set — ${name === "FEEDBACK_INBOUND_TOKEN" ? "all" : name.split("_")[0]?.toLowerCase()} feedback receiver will 401`);
}

// Postmark/Brevo stay BACK-COMPAT (token-only) when their secret is unset — no
// hard 401 like the signed receivers above — so warn instead that anyone with
// FEEDBACK_INBOUND_TOKEN can post forged bounces/complaints there.
for (const [name, val, mechanism] of [
  ["POSTMARK_WEBHOOK_SECRET", process.env.POSTMARK_WEBHOOK_SECRET, "HTTP Basic Auth"],
  ["BREVO_WEBHOOK_SECRET", process.env.BREVO_WEBHOOK_SECRET, "HMAC signature"],
] as const) {
  if (!val) {
    console.warn(
      `[feedback] WARNING: ${name} is not set — the ${name.split("_")[0]!.toLowerCase()} ` +
        `feedback receiver is TOKEN-ONLY (any holder of FEEDBACK_INBOUND_TOKEN can forge ` +
        `bounces/complaints). Set ${name} to enforce ${mechanism} fail-closed.`,
    );
  }
}
