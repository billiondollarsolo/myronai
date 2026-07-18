import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { getDb, schema } from "@myronai/db";
import { assertPublicUrl } from "@myronai/core";
import { enqueue, QUEUES, type WebhookJob } from "@myronai/queue";
import { randomId } from "@myronai/config";

/**
 * Webhook delivery worker.
 *
 * Job shapes:
 *   1. Fan-out (no webhook_id): expand once into one per-subscriber job with a
 *      shared event_id, then return. Retries never re-fan-out.
 *   2. Per-webhook (webhook_id set): POST the signed payload to that subscriber.
 *      On non-2xx / network error, throw so BullMQ's attempts/backoff retry
 *      (max 5). No manual re-enqueue, no whole-org re-fan-out.
 *
 * Signature: HMAC-SHA256 of the raw body using the webhook secret, sent in the
 * `X-MyronAI-Signature` header as `sha256=<hex>`. Recipients MUST verify.
 */
export function startWebhooksWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    QUEUES.webhooks,
    async (job: Job) => {
      const data = job.data as WebhookJob;

      // Per-webhook delivery (retries accumulate attemptsMade on this job).
      if (data.webhook_id) {
        return deliverOne(data, job.attemptsMade);
      }

      // Fan-out once into per-webhook jobs with a stable event_id.
      return fanOut(data);
    },
    { connection, concurrency: 16 },
  );
}

async function fanOut(data: WebhookJob) {
  const db = getDb();
  const { org_id, event, payload, inbox_id } = data;
  const event_id = data.event_id ?? `evt_${randomId().slice(0, 20)}`;

  const webhooks = await db
    .select()
    .from(schema.webhooks)
    .where(and(eq(schema.webhooks.org_id, org_id), eq(schema.webhooks.status, "active")));

  let eventPodId: string | null | undefined = undefined;
  const anyPodScoped = webhooks.some((w) => w.pod_id && w.events.includes(event));
  if (anyPodScoped && inbox_id) {
    const row = await db
      .select({ pod_id: schema.inboxes.pod_id })
      .from(schema.inboxes)
      .where(eq(schema.inboxes.id, inbox_id))
      .limit(1);
    eventPodId = row[0]?.pod_id ?? null;
  }

  const subscribed = webhooks.filter((w) => {
    if (!w.events.includes(event)) return false;
    if (w.pod_id) return eventPodId === w.pod_id;
    if (w.inbox_ids && w.inbox_ids.length > 0) {
      return !!inbox_id && w.inbox_ids.includes(inbox_id);
    }
    return true;
  });
  if (subscribed.length === 0) return { status: "no_subscribers" };

  await Promise.all(
    subscribed.map((wh) =>
      enqueue(
        QUEUES.webhooks,
        {
          org_id,
          event,
          payload,
          inbox_id,
          webhook_id: wh.id,
          event_id,
        } satisfies WebhookJob,
        // Stable jobId so a double fan-out of the same event doesn't double-deliver.
        { jobId: `${event_id}:${wh.id}` },
      ),
    ),
  );
  return { status: "fanned_out", count: subscribed.length, event_id };
}

async function deliverOne(data: WebhookJob, attemptsMade: number) {
  const db = getDb();
  const { org_id, event, payload, inbox_id, webhook_id, event_id } = data;
  if (!webhook_id) throw new Error("deliverOne requires webhook_id");

  const rows = await db
    .select()
    .from(schema.webhooks)
    .where(and(eq(schema.webhooks.id, webhook_id), eq(schema.webhooks.org_id, org_id)))
    .limit(1);
  const wh = rows[0];
  if (!wh) return { status: "missing_webhook" };
  if (wh.status !== "active") return { status: "disabled" };

  const stableEventId = event_id ?? `evt_${randomId().slice(0, 20)}`;
  const deliveryId = `whd_${randomId().slice(0, 16)}`;
  const body = JSON.stringify({
    type: event,
    event_id: stableEventId,
    at: new Date().toISOString(),
    org_id,
    inbox_id,
    data: payload,
  });
  const sig = "sha256=" + createHmac("sha256", wh.secret).update(body).digest("hex");

  // SSRF guard: reject private/loopback/metadata destinations before fetch.
  try {
    await assertPublicUrl(wh.url);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await db.insert(schema.webhook_deliveries).values({
      id: deliveryId,
      webhook_id: wh.id,
      event,
      payload: { type: event, event_id: stableEventId, data: payload },
      attempts: attemptsMade + 1,
      response_status: 0,
      // Never store internal response bodies; status-only for SSRF failures.
      response_body: `blocked: ${reason}`.slice(0, 200),
    });
    // Do not retry SSRF blocks — they will never succeed.
    return { status: "blocked_ssrf", reason };
  }

  try {
    const res = await fetch(wh.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-myronai-signature": sig,
        "x-myronai-event": event,
        "x-myronai-delivery": deliveryId,
        "x-myronai-timestamp": String(Date.now()),
        "x-myronai-event-id": stableEventId,
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });

    const ok = res.status >= 200 && res.status < 300;
    // Close the SSRF/read-back oracle: never persist non-2xx response bodies.
    await db.insert(schema.webhook_deliveries).values({
      id: deliveryId,
      webhook_id: wh.id,
      event,
      payload: JSON.parse(body),
      response_status: res.status,
      response_body: ok ? undefined : `http_${res.status}`,
      attempts: attemptsMade + 1,
      delivered_at: ok ? new Date() : null,
    });

    if (!ok) {
      // Drain any response body without storing it, then throw for BullMQ retry.
      await res.text().catch(() => undefined);
      throw new Error(`webhook delivery failed: HTTP ${res.status}`);
    }
    return { status: "delivered", delivery_id: deliveryId, event_id: stableEventId };
  } catch (err) {
    // Network / timeout / redirect errors — record status-only and rethrow for retry.
    const reason = err instanceof Error ? err.message : String(err);
    // Avoid double-insert if we already recorded the HTTP failure above.
    if (!reason.startsWith("webhook delivery failed: HTTP")) {
      await db.insert(schema.webhook_deliveries).values({
        id: deliveryId,
        webhook_id: wh.id,
        event,
        payload: JSON.parse(body),
        attempts: attemptsMade + 1,
        response_body: reason.slice(0, 200),
      });
    }
    throw err instanceof Error ? err : new Error(reason);
  }
}
