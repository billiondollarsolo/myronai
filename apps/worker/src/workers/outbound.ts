import { and, eq } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { getDb, schema } from "@myronai/db";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES, type WebhookJob, type OutboundJob } from "@myronai/queue";
import { sendWithChain } from "../providers/index.js";
import type { OutboundMessage } from "../providers/types.js";
import { publishEvent, makeEvent, snippet, recordUsage, recordEvent, isSuppressed, srs0Encode } from "@myronai/core";

/**
 * Outbound worker. Sends queued messages via the domain's configured provider.
 *
 * Job payload: { message_id, draft_id? }
 *
 * Flow:
 *   1. Load message + inbox + domain.
 *   2. Resolve provider (domain.outbound_provider → default).
 *   3. Build OutboundMessage (with per-domain DKIM if configured).
 *   4. Send; record provider message-id; mark delivered.
 *   5. Fire message.sent webhook + WS event.
 *   6. On failure: mark failed, schedule retry with backoff.
 */
export function startOutboundWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    QUEUES.outbound,
    async (job: Job) => {
      const db = getDb();
      const { message_id, draft_id } = job.data as OutboundJob;

      const msgRows = await db.select().from(schema.messages).where(eq(schema.messages.id, message_id)).limit(1);
      const msg = msgRows[0];
      if (!msg) throw new Error(`message ${message_id} not found`);
      if (msg.direction !== "outbound") {
        throw new Error(`message ${message_id} is not outbound (dir=${msg.direction})`);
      }

      const inboxRows = await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, msg.inbox_id)).limit(1);
      const inbox = inboxRows[0];
      if (!inbox) throw new Error(`inbox for message ${message_id} not found`);

      const domainRows = await db.select().from(schema.domains).where(eq(schema.domains.id, inbox.domain_id)).limit(1);
      const domain = domainRows[0];
      if (!domain) throw new Error(`domain for inbox ${inbox.id} not found`);

      // Load attachments
      const attachments = await db
        .select()
        .from(schema.attachments)
        .where(eq(schema.attachments.message_id, msg.id));

      const outbound: OutboundMessage = {
        from: msg.from_address,
        to: msg.to_addresses,
        cc: msg.cc_addresses.length ? msg.cc_addresses : undefined,
        bcc: msg.bcc_addresses.length ? msg.bcc_addresses : undefined,
        subject: msg.subject,
        text: msg.text_body ?? undefined,
        html: msg.html_body ?? undefined,
        headers: msg.headers,
        dkim:
          domain.dkim_private_key && domain.dkim_selector
            ? {
                domainName: domain.name,
                keySelector: domain.dkim_selector,
                privateKey: domain.dkim_private_key,
              }
            : undefined,
        attachments: await Promise.all(
          attachments.map(async (a) => ({
            filename: a.filename,
            content: await getStore().get(a.storage_key),
            contentType: a.content_type,
            cid: a.cid ?? undefined,
          })),
        ),
      };

      // ── SRS envelope-from rewrite for forwarded mail ──
      // Forwarded messages (created by the ingest worker with a "Fwd:" subject,
      // or any message whose From differs from the original sender) break SPF at
      // the final recipient. SRS rewrites the envelope sender (MAIL FROM) so the
      // bounce returns to us while the From header is preserved.
      const srsSecret = process.env.SRS_SECRET;
      const srsBouncer = process.env.SRS_BOUNCER_DOMAIN ?? domain.return_path_domain ?? `srs.${domain.name}`;
      const isForward =
        /^fwd?:\s/i.test(msg.subject) || // ingest worker marks forwards with "Fwd:"
        Boolean(msg.headers && (msg.headers["x-myronai-forwarded"] || msg.headers["x-myronai-forward"]));
      if (isForward && srsSecret) {
        outbound.envelopeFrom = srs0Encode(msg.from_address, srsBouncer, srsSecret);
        outbound.headers = {
          ...outbound.headers,
          "x-myronai-srs": outbound.envelopeFrom,
        };
      }

      // ── Suppression check: skip recipients who have bounced/complained.
      // Per-recipient so we can partial-send to the still-good addresses.
      const suppressedRecipients: string[] = [];
      const allowedRecipients: string[] = [];
      for (const recipient of outbound.to) {
        const s = await isSuppressed(msg.org_id, recipient).catch(() => ({ suppressed: false }));
        if (s.suppressed) {
          suppressedRecipients.push(recipient);
        } else {
          allowedRecipients.push(recipient);
        }
      }
      if (suppressedRecipients.length > 0) {
        await recordEvent({
          org_id: msg.org_id,
          category: "message",
          event_type: "message.suppressed",
          actor_type: "system",
          target_type: "message",
          target_id: msg.id,
          metadata: { suppressed_recipients: suppressedRecipients },
        }).catch(() => {});
      }

      // If ALL recipients are suppressed, reject the send entirely.
      if (allowedRecipients.length === 0 && suppressedRecipients.length > 0) {
        await db
          .update(schema.messages)
          .set({
            status: "failed",
            headers: { ...msg.headers, "x-myronai-suppressed": suppressedRecipients.join(",") },
          })
          .where(eq(schema.messages.id, msg.id));
        const rejectPayload = {
          message_id: msg.id,
          thread_id: msg.thread_id,
          from: msg.from_address,
          subject: msg.subject,
          reason: "suppressed_recipient",
          suppressed_recipients: suppressedRecipients,
        };
        await enqueue(QUEUES.webhooks, {
          org_id: msg.org_id,
          inbox_id: msg.inbox_id,
          event: "message.rejected",
          payload: rejectPayload,
        });
        await publishEvent(makeEvent("message.rejected", msg.inbox_id, msg.org_id, rejectPayload));
        console.log(`[outbound] rejected ${msg.id}: all recipients suppressed (${suppressedRecipients.join(",")})`);
        return { status: "suppressed", suppressed_recipients: suppressedRecipients };
      }
      // Trim to allowed recipients for the send.
      outbound.to = allowedRecipients;

      try {
        // Send through the ordered provider chain (SEND_PROVIDERS), falling back
        // to the domain/default single provider when unset. `result.provider` is
        // the provider that actually delivered — persist it for observability.
        const result = await sendWithChain(outbound, domain.outbound_provider ?? undefined);

        await db
          .update(schema.messages)
          .set({
            status: "sent",
            message_id_header: msg.message_id_header ?? result.providerMessageId,
            headers: { ...msg.headers, "x-myronai-provider": result.provider, "x-myronai-provider-id": result.providerMessageId },
          })
          .where(eq(schema.messages.id, msg.id));

        // If this originated from an approved draft, no further draft change needed
        // (the approvals route already set state=sent).

        // Fire webhook + WS
        const payload = {
          message_id: msg.id,
          thread_id: msg.thread_id,
          from: msg.from_address,
          to: msg.to_addresses,
          subject: msg.subject,
          snippet: snippet(msg.text_body ?? msg.html_body ?? "", 140),
          provider: result.provider,
          provider_message_id: result.providerMessageId,
        };
        const webhookData: WebhookJob = {
          org_id: msg.org_id,
          inbox_id: msg.inbox_id,
          event: "message.sent",
          payload,
        };
        await enqueue(QUEUES.webhooks, webhookData);
        await publishEvent(makeEvent("message.sent", msg.inbox_id, msg.org_id, payload));

        // ── message.delivered (G9) ──
        // Most providers confirm acceptance (not end-to-end delivery) synchronously;
        // we treat provider acceptance as "delivered" — the standard approximation
        // until a true DSN/MDN is received via the feedback loop.
        const deliveredPayload = { ...payload };
        const deliveredWebhook: WebhookJob = {
          org_id: msg.org_id,
          inbox_id: msg.inbox_id,
          event: "message.delivered",
          payload: deliveredPayload,
        };
        await enqueue(QUEUES.webhooks, deliveredWebhook).catch(() => {});
        await publishEvent(makeEvent("message.delivered", msg.inbox_id, msg.org_id, deliveredPayload)).catch(() => {});

        // High-volume event log (opt-in via org settings)
        await recordEvent({
          org_id: msg.org_id,
          category: "message",
          event_type: "message.sent",
          actor_type: "system",
          target_type: "message",
          target_id: msg.id,
          metadata: { from: msg.from_address, to: msg.to_addresses, subject: msg.subject },
        }).catch(() => {});

        // Metering: count sent messages for quota
        await recordUsage(msg.org_id, "message_sent").catch(() => {});

        console.log(`[outbound] sent ${msg.id} via ${result.provider} (provider id ${result.providerMessageId})`);
        return { status: "sent", provider: result.provider };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        await db
          .update(schema.messages)
          .set({ status: "failed", headers: { ...msg.headers, "x-myronai-error": reason } })
          .where(eq(schema.messages.id, msg.id));

        // Retry with exponential backoff: up to 5 attempts
        if (job.attemptsMade < 5) {
          throw err; // BullMQ will retry per queue config
        }
        console.error(`[outbound] FAILED ${msg.id} after retries: ${reason}`, err);
        return { status: "failed", reason };
      }
    },
      {
      connection,
      concurrency: 8,
    },
  );
}
