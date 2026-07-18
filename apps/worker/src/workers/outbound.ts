import { and, eq } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { getDb, schema } from "@myronai/db";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES, type WebhookJob, type OutboundJob } from "@myronai/queue";
import { sendWithChain } from "../providers/index.js";
import type { OutboundMessage } from "../providers/types.js";
import { publishEvent, makeEvent, snippet, recordUsage, recordEvent, isSuppressed, srs0Encode, decryptSecret } from "@myronai/core";
import {
  shouldDedupeOutbound,
  providerIdempotencyKey,
  persistProviderAcceptThenSent,
} from "./outbound-idempotency.js";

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
      // Idempotency latch: already-sent OR prior provider-accept (phase-1 write
      // completed before crash) — never re-call the provider.
      if (shouldDedupeOutbound(msg)) {
        const provider = (msg.headers as Record<string, string> | null)?.["x-myronai-provider"];
        // Bounce/complaint are real terminal feedback — leave them alone.
        // "failed" after a latched accept is a false failure (side-effect crash);
        // promote to sent so delivery state matches the provider.
        if (msg.status === "bounced" || msg.status === "complained") {
          return { status: msg.status, provider: provider ?? undefined, deduped: true };
        }
        if (msg.status !== "sent" && msg.status !== "delivered") {
          await db
            .update(schema.messages)
            .set({ status: "sent" })
            .where(eq(schema.messages.id, msg.id));
        }
        // Re-run post-accept side effects with stable jobIds so a crash after
        // provider-accept but before webhooks still completes the pipeline
        // without double-sending email.
        const providerMessageId =
          msg.provider_message_id ??
          (msg.headers as Record<string, string> | null)?.["x-myronai-provider-id"] ??
          undefined;
        // Webhooks only (stable jobIds) — skip metering so a retry cannot double-count.
        await emitOutboundSideEffects({
          msg,
          provider: provider ?? "unknown",
          providerMessageId,
          meter: false,
        }).catch((e) => {
          console.warn(
            `[outbound] side effects on dedupe path for ${msg.id}:`,
            e instanceof Error ? e.message : e,
          );
        });
        return {
          status: msg.status === "delivered" ? "delivered" : "sent",
          provider: provider ?? undefined,
          deduped: true,
        };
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
                // Decrypt at-rest DKIM key for signing. Legacy plaintext keys
                // (no gcmv1 prefix) pass through unchanged.
                privateKey: decryptSecret(domain.dkim_private_key),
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
        const idemKey = providerIdempotencyKey(msg.id);
        const claimHeaders = {
          ...((msg.headers as Record<string, string> | null) ?? {}),
          "x-myronai-send-attempt": String(job.attemptsMade + 1),
          "x-myronai-idempotency-key": idemKey,
        };
        await db
          .update(schema.messages)
          .set({ headers: claimHeaders })
          .where(and(eq(schema.messages.id, msg.id), eq(schema.messages.status, "queued")));

        // Provider API Idempotency-Key (HTTP) — separate from MIME headers.
        outbound.idempotencyKey = idemKey;

        // Send through the ordered provider chain (SEND_PROVIDERS), falling back
        // to the domain/default single provider when unset. `result.provider` is
        // the provider that actually delivered — persist it for observability.
        const result = await sendWithChain(outbound, domain.outbound_provider ?? undefined);

        // Two-phase persist: phase-1 latches provider_message_id BEFORE status=sent
        // so a crash mid-write still de-dupes on BullMQ retry.
        await persistProviderAcceptThenSent({
          messageId: msg.id,
          provider: result.provider,
          providerMessageId: result.providerMessageId,
          messageIdHeader: msg.message_id_header,
          baseHeaders: claimHeaders,
          update: async (fields) => {
            await db
              .update(schema.messages)
              .set(fields as Partial<typeof schema.messages.$inferInsert>)
              .where(eq(schema.messages.id, msg.id));
          },
        });

        // If this originated from an approved draft, no further draft change needed
        // (the approvals route already set state=sent).

        await emitOutboundSideEffects({
          msg,
          provider: result.provider,
          providerMessageId: result.providerMessageId,
          meter: true,
        });

        console.log(`[outbound] sent ${msg.id} via ${result.provider} (provider id ${result.providerMessageId})`);
        return { status: "sent", provider: result.provider };
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        // Re-read: if provider already accepted (phase-1/2 latch), never stamp
        // status=failed over a successful delivery or wipe provider-id headers.
        const again = (
          await db.select().from(schema.messages).where(eq(schema.messages.id, message_id)).limit(1)
        )[0];
        if (again && shouldDedupeOutbound(again)) {
          if (again.status !== "sent" && again.status !== "delivered" && again.status !== "bounced" && again.status !== "complained") {
            await db
              .update(schema.messages)
              .set({ status: "sent" })
              .where(eq(schema.messages.id, msg.id));
          }
          // Side-effect failure only — rethrow so BullMQ can retry webhooks etc.
          if (job.attemptsMade < 5) throw err;
          console.error(`[outbound] post-accept side effects failed ${msg.id}: ${reason}`, err);
          return { status: "sent", provider: (again.headers as Record<string, string> | null)?.["x-myronai-provider"], partial: true };
        }

        await db
          .update(schema.messages)
          .set({
            status: "failed",
            headers: {
              ...((again?.headers as Record<string, string> | null) ?? msg.headers ?? {}),
              "x-myronai-error": reason,
            },
          })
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

/**
 * Post-accept fan-out: webhooks + WS + optional metering.
 * Stable BullMQ jobIds make retries idempotent (no double fan-out / storm).
 * Duplicate jobId is treated as success (already enqueued on a prior attempt).
 */
async function emitOutboundSideEffects(opts: {
  msg: {
    id: string;
    org_id: string;
    inbox_id: string;
    thread_id: string;
    from_address: string;
    to_addresses: string[];
    subject: string;
    text_body: string | null;
    html_body: string | null;
  };
  provider: string;
  providerMessageId?: string | null;
  /** When false (dedupe/retry path), skip usage + event log to avoid double-count. */
  meter: boolean;
}): Promise<void> {
  const { msg, provider, providerMessageId, meter } = opts;
  const payload = {
    message_id: msg.id,
    thread_id: msg.thread_id,
    from: msg.from_address,
    to: msg.to_addresses,
    subject: msg.subject,
    snippet: snippet(msg.text_body ?? msg.html_body ?? "", 140),
    provider,
    provider_message_id: providerMessageId,
  };
  const sentJob: WebhookJob = {
    org_id: msg.org_id,
    inbox_id: msg.inbox_id,
    event: "message.sent",
    payload,
    event_id: `outbound_sent_${msg.id}`,
  };
  await enqueueOnce(QUEUES.webhooks, sentJob, `wh:message.sent:${msg.id}`);
  await publishEvent(makeEvent("message.sent", msg.inbox_id, msg.org_id, payload)).catch(() => {});

  const deliveredJob: WebhookJob = {
    org_id: msg.org_id,
    inbox_id: msg.inbox_id,
    event: "message.delivered",
    payload: { ...payload },
    event_id: `outbound_delivered_${msg.id}`,
  };
  await enqueueOnce(QUEUES.webhooks, deliveredJob, `wh:message.delivered:${msg.id}`);
  await publishEvent(makeEvent("message.delivered", msg.inbox_id, msg.org_id, { ...payload })).catch(() => {});

  if (meter) {
    await recordEvent({
      org_id: msg.org_id,
      category: "message",
      event_type: "message.sent",
      actor_type: "system",
      target_type: "message",
      target_id: msg.id,
      metadata: { from: msg.from_address, to: msg.to_addresses, subject: msg.subject },
    }).catch(() => {});

    await recordUsage(msg.org_id, "message_sent").catch(() => {});
  }
}

/** enqueue with jobId; ignore BullMQ "job id already exists" on retry. */
async function enqueueOnce(
  queue: typeof QUEUES.webhooks,
  data: WebhookJob,
  jobId: string,
): Promise<void> {
  try {
    await enqueue(queue, data, { jobId });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/already exists|JobId|custom id|duplicat/i.test(msg)) return;
    throw e;
  }
}
