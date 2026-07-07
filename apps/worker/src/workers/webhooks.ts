import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { getDb, schema } from "@myronai/db";
import { enqueue, QUEUES, type WebhookJob } from "@myronai/queue";
import { randomId } from "@myronai/config";

/**
 * Webhook delivery worker. For each event, finds all active webhooks in the org
 * subscribed to that event type, and POSTs the signed payload to each.
 *
 * Signature: HMAC-SHA256 of the raw body using the webhook secret, sent in the
 * `X-MyronAI-Signature` header as `sha256=<hex>`. Recipients MUST verify.
 *
 * Retries: exponential backoff, up to 5 attempts, recorded in
 * webhook_deliveries for the UI's delivery log.
 */
export function startWebhooksWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    QUEUES.webhooks,
    async (job: Job) => {
      const db = getDb();
      const { org_id, event, payload, inbox_id } = job.data as WebhookJob;

      const webhooks = await db
        .select()
        .from(schema.webhooks)
        .where(and(eq(schema.webhooks.org_id, org_id), eq(schema.webhooks.status, "active")));

      // Pod isolation: if any pod-scoped webhook subscribes to this event, resolve
      // the event's inbox pod once so a pod webhook only fires for its own pod.
      let eventPodId: string | null | undefined = undefined;
      const anyPodScoped = webhooks.some((w) => w.pod_id && w.events.includes(event));
      if (anyPodScoped && inbox_id) {
        const row = await db.select({ pod_id: schema.inboxes.pod_id }).from(schema.inboxes).where(eq(schema.inboxes.id, inbox_id)).limit(1);
        eventPodId = row[0]?.pod_id ?? null;
      }

      const subscribed = webhooks.filter((w) => {
        if (!w.events.includes(event)) return false;
        // Pod-scoped webhooks only receive events for inboxes in their pod.
        if (w.pod_id) {
          return eventPodId === w.pod_id;
        }
        // inbox_ids filter: when set (non-empty), only deliver events for those inboxes.
        // Events without an inbox_id (e.g. domain.verified) are delivered only to
        // unfiltered webhooks.
        if (w.inbox_ids && w.inbox_ids.length > 0) {
          return !!inbox_id && w.inbox_ids.includes(inbox_id);
        }
        return true;
      });
      if (subscribed.length === 0) return { status: "no_subscribers" };

      const body = JSON.stringify({
        type: event,
        at: new Date().toISOString(),
        org_id,
        inbox_id,
        data: payload,
      });

      const results: Promise<unknown>[] = [];
      for (const wh of subscribed) {
        results.push(deliver(wh, event, body, job.attemptsMade));
      }
      await Promise.allSettled(results);
      return { status: "delivered", count: subscribed.length };
    },
    { connection, concurrency: 16 },
  );
}

async function deliver(
  wh: typeof schema.webhooks.$inferSelect,
  event: string,
  body: string,
  attemptsMade: number,
) {
  const db = getDb();
  const sig = "sha256=" + createHmac("sha256", wh.secret).update(body).digest("hex");

  // Record the delivery attempt
  const deliveryId = `whd_${randomId().slice(0, 16)}`;
  try {
    const res = await fetch(wh.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-myronai-signature": sig,
        "x-myronai-event": event,
        "x-myronai-delivery": deliveryId,
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });

    const ok = res.status >= 200 && res.status < 300;
    const responseBody = ok ? undefined : await res.text().catch(() => undefined);

    await db.insert(schema.webhook_deliveries).values({
      id: deliveryId,
      webhook_id: wh.id,
      event,
      payload: JSON.parse(body),
      response_status: res.status,
      response_body: responseBody?.slice(0, 2000),
      attempts: attemptsMade + 1,
      delivered_at: ok ? new Date() : null,
    });

    if (!ok && attemptsMade < 5) {
      // Re-enqueue with backoff
      await enqueue(
        QUEUES.webhooks,
        { org_id: wh.org_id, inbox_id: "", event, payload: JSON.parse(body) } satisfies WebhookJob,
        { delay: Math.min(1000 * 2 ** attemptsMade, 60_000) },
      );
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await db.insert(schema.webhook_deliveries).values({
      id: deliveryId,
      webhook_id: wh.id,
      event,
      payload: JSON.parse(body),
      attempts: attemptsMade + 1,
      response_body: reason.slice(0, 2000),
    });
    if (attemptsMade < 5) {
      await enqueue(
        QUEUES.webhooks,
        { org_id: wh.org_id, inbox_id: "", event, payload: JSON.parse(body) } satisfies WebhookJob,
        { delay: Math.min(1000 * 2 ** attemptsMade, 60_000) },
      );
    }
  }
}
