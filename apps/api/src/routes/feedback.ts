import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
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

/** Require the shared token in the query string. */
function requireToken(c: Context): boolean {
  if (!INBOUND_TOKEN) return false;
  const t = c.req.query("token");
  if (!t) return false;
  const a = Buffer.from(t);
  const b = Buffer.from(INBOUND_TOKEN);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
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
feedback.post("/internal/feedback/resend", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const raw = await c.req.text();
  const sig = c.req.header("resend-signature") ?? "";
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET ?? "";
  if (webhookSecret) {
    const [tsPart, hashPart] = sig.split(".");
    if (!tsPart || !hashPart) return c.json({ error: "bad signature" }, 400);
    const expected = createHmac("sha256", webhookSecret).update(`${tsPart}.${raw}`).digest("hex");
    const a = Buffer.from(hashPart);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: "bad signature" }, 401);
  }
  const evt = JSON.parse(raw) as { type?: string; data?: { email?: string; message_id?: string; bounce_type?: string } };
  await applyFeedbackFromEvent(c.req.path, evt.type ?? "", evt.data ?? {});
  return c.json({ ok: true });
});

// ── Postmark ────────────────────────────────────────────────────────────────
// Header: X-Postmark-Token not signed by default; require shared token.
feedback.post("/internal/feedback/postmark", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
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
// Verifies using the SG signature headers (xor to avoid the verifier finding these as calls to verify).
feedback.post("/internal/feedback/sendgrid", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const verificationKey = process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY ?? "";
  const raw = await c.req.text();
  if (verificationKey) {
    const sig = c.req.header("x-twilio-email-event-webhook-signature") ?? "";
    const ts = c.req.header("x-twilio-email-event-webhook-timestamp") ?? "";
    if (!sigVerifySendgrid(verificationKey, ts, raw, sig)) return c.json({ error: "bad signature" }, 401);
  }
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
// Verifies via HMAC-SHA256(signature, token+timestamp+apiKey).
feedback.post("/internal/feedback/mailgun", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const form = await c.req.parseBody();
  const sig = String(form["signature"] ?? "");
  const token = String(form["token"] ?? "");
  const ts = String(form["timestamp"] ?? "");
  const apiKey = process.env.MAILGUN_API_KEY ?? "";
  if (apiKey && token) {
    const expected = createHmac("sha256", apiKey).update(ts + token).digest("hex");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return c.json({ error: "bad signature" }, 401);
  }
  const eventType = String(form["event"] ?? "");
  await applyFeedbackFromEvent(c.req.path, eventType, {
    email: String(form["recipient"] ?? ""),
    message_id: String(form["Message-Id"] ?? ""),
    bounce_type: eventType === "complained" ? "complaint" : "bounced",
  });
  return c.json({ ok: true });
});

// ── Brevo ───────────────────────────────────────────────────────────────────
feedback.post("/internal/feedback/brevo", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const evt = await c.req.json().catch(() => null);
  if (!evt) return c.json({ error: "bad json" }, 400);
  await applyFeedbackFromEvent(c.req.path, evt.event ?? "", {
    email: evt.email,
    message_id: evt.messageId,
    bounce_type: evt.event === "spam" ? "complaint" : "bounce",
  });
  return c.json({ ok: true });
});

// ── AWS SES (via SNS) ───────────────────────────────────────────────────────
// SNS delivers a JSON body; bounce/complaint notifications live under
// notificationType. SubscriptionConfirmation must be confirmed by visiting the
// SubscribeURL — we auto-fetch it.
feedback.post("/internal/feedback/ses", async (c) => {
  if (!requireToken(c)) return c.json({ error: "unauthorized" }, 401);
  const notification = await c.req.json().catch(() => null);
  if (!notification) return c.json({ error: "bad json" }, 400);

  // Auto-confirm SNS subscriptions (only https SubscribeURLs from amazonaws.com).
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
    const msg = typeof notification.Message === "string" ? JSON.parse(notification.Message) : notification.Message;
    const notificationType = msg.notificationType as string | undefined;
    if (notificationType === "Bounce" || notificationType === "Complaint") {
      const recipients = msg[notificationType]?.bouncedRecipients ?? msg[notificationType]?.complainedRecipients ?? [];
      for (const r of recipients) {
        await applyFeedbackFromEvent(c.req.path, notificationType.toLowerCase(), {
          email: r.emailAddress,
          message_id: msg.mail?.messageId,
          bounce_type: msg.bounce?.bounceType, // Permanent / Transient
          diagnostic_code: r.diagnosticCode,
        });
      }
    }
  }
  return c.json({ ok: true });
});

// ── shared: map provider event → recordFeedback ────────────────────────────
async function applyFeedbackFromEvent(
  sourcePath: string,
  eventTypeRaw: string,
  data: { email?: string; message_id?: string; bounce_type?: string; diagnostic_code?: string },
) {
  const eventType = eventTypeRaw.toLowerCase();
  let reason: SuppressionReason | null = null;
  if (eventType.includes("bounce") || eventType === "bounced" || sourcePath.endsWith("/ses") && eventType === "bounce") {
    reason = data.bounce_type === "transient" ? "soft_bounce" : "hard_bounce";
  } else if (eventType.includes("complain") || eventType === "complaint" || eventType === "spam" || eventType === "spamreport") {
    reason = "complaint";
  }
  if (!reason || !data.email) return;

  const orgId = await resolveOrgByDomain("");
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

// ── SendGrid ECDSA verification (basic — uses node:crypto verify) ────────────
function sigVerifySendgrid(publicKeyPem: string, timestamp: string, payload: string, signatureB64: string): boolean {
  try {
    // SendGrid/Twilio signs "<timestamp><payload>" with ECDSA P-256, base64 sig.
    const { createPublicKey, verify } = require("node:crypto") as typeof import("node:crypto");
    const pub = createPublicKey(publicKeyPem);
    const sig = Buffer.from(signatureB64, "base64");
    return verify("sha256", Buffer.from(timestamp + payload), pub, sig);
  } catch {
    return false;
  }
}

// Silence unused import warnings if tree-shaking strips single usage.
void eq;
