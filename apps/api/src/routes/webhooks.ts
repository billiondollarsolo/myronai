import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { CreateWebhookSchema, PatchWebhookSchema } from "@myronai/contracts";
import { enqueue, QUEUES } from "@myronai/queue";
import { db, schema } from "@myronai/db";
import { randomId, randomToken } from "@myronai/config";
import { requireAuth, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";

type Vars = { principal: AuthPrincipal };
export const webhooks = new Hono<{ Variables: Vars }>();

/**
 * Build a per-webhook redeliver job (never whole-org fan-out).
 * Exported for unit tests — assert webhook_id is set and payload is unwrapped.
 */
export function buildRedeliverJob(opts: {
  orgId: string;
  webhookId: string;
  deliveryId: string;
  event: string;
  payload: unknown;
}): {
  org_id: string;
  inbox_id: null;
  event: string;
  payload: Record<string, unknown>;
  webhook_id: string;
  event_id: string;
  manual_delivery_id: string;
} {
  const stored = opts.payload as Record<string, unknown> | null;
  const inner =
    stored && typeof stored === "object" && "data" in stored && stored.data && typeof stored.data === "object"
      ? (stored.data as Record<string, unknown>)
      : ((stored as Record<string, unknown>) ?? {});
  const eventId =
    stored && typeof stored === "object" && typeof stored.event_id === "string"
      ? stored.event_id
      : `redeliver_${opts.deliveryId}`;
  return {
    org_id: opts.orgId,
    inbox_id: null,
    event: opts.event,
    payload: inner,
    webhook_id: opts.webhookId,
    event_id: eventId,
    manual_delivery_id: opts.deliveryId,
  };
}

webhooks.get("/v1/webhooks", requireAuth(), requireScope("webhooks:manage"), async (c) => {
  const p = c.get("principal")!;
  const rows = await db
    .select({
      id: schema.webhooks.id,
      org_id: schema.webhooks.org_id,
      url: schema.webhooks.url,
      events: schema.webhooks.events,
      inbox_ids: schema.webhooks.inbox_ids,
      status: schema.webhooks.status,
      created_at: schema.webhooks.created_at,
    })
    .from(schema.webhooks)
    .where(and(eq(schema.webhooks.org_id, p.org_id), p.pod_id != null ? eq(schema.webhooks.pod_id, p.pod_id) : undefined))
    .orderBy(desc(schema.webhooks.created_at));
  return c.json({ items: rows, total: rows.length });
});

webhooks.post(
  "/v1/webhooks",
  requireAuth(),
  requireScope("webhooks:manage"),
  zValidator("json", CreateWebhookSchema),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    const id = `wh_${randomId().slice(0, 20)}`;
    const secret = `whsec_${randomToken(24)}`;
    const [created] = await db
      .insert(schema.webhooks)
      .values({
        id,
        org_id: p.org_id,
        pod_id: p.pod_id ?? null,
        url: body.url,
        events: body.events,
        inbox_ids: body.inbox_ids ?? null,
        secret,
      })
      .returning();
    return c.json(
      {
        id: created!.id,
        org_id: created!.org_id,
        url: created!.url,
        events: created!.events,
        inbox_ids: created!.inbox_ids,
        status: created!.status,
        secret, // shown once
        created_at: created!.created_at.toISOString(),
      },
      201,
    );
  },
);

webhooks.delete("/v1/webhooks/:id", requireAuth(), requireScope("webhooks:manage"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  await db
    .delete(schema.webhooks)
    .where(and(eq(schema.webhooks.id, id), eq(schema.webhooks.org_id, p.org_id), p.pod_id != null ? eq(schema.webhooks.pod_id, p.pod_id) : undefined));
  return c.json({ deleted: true, id });
});

// PATCH /v1/webhooks/:id — update url/events/status without recreating
webhooks.patch(
  "/v1/webhooks/:id",
  requireAuth(),
  requireScope("webhooks:manage"),
  zValidator("json", PatchWebhookSchema),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    const body = c.req.valid("json");
    const [updated] = await db
      .update(schema.webhooks)
      .set({
        ...(body.url !== undefined ? { url: body.url } : {}),
        ...(body.events !== undefined ? { events: body.events } : {}),
        ...(body.inbox_ids !== undefined ? { inbox_ids: body.inbox_ids } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      })
      .where(and(eq(schema.webhooks.id, id), eq(schema.webhooks.org_id, p.org_id), p.pod_id != null ? eq(schema.webhooks.pod_id, p.pod_id) : undefined))
      .returning();
    if (!updated) throw Errors.notFound("Webhook not found");
    return c.json(updated);
  },
);

// POST /v1/webhooks/:id/deliveries/:deliveryId/redeliver — manually replay a delivery
webhooks.post("/v1/webhooks/:id/deliveries/:deliveryId/redeliver", requireAuth(), requireScope("webhooks:manage"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const deliveryId = c.req.param("deliveryId");
  const wh = (await db.select().from(schema.webhooks).where(eq(schema.webhooks.id, id)).limit(1))[0];
  if (!wh || wh.org_id !== p.org_id || (p.pod_id != null && wh.pod_id !== p.pod_id)) throw Errors.notFound("Webhook not found");
  const delivery = (
    await db
      .select()
      .from(schema.webhook_deliveries)
      .where(and(eq(schema.webhook_deliveries.id, deliveryId), eq(schema.webhook_deliveries.webhook_id, id)))
      .limit(1)
  )[0];
  if (!delivery) throw Errors.notFound("Delivery not found");
  // Replay against THIS webhook only (not whole-org fan-out).
  const job = buildRedeliverJob({
    orgId: wh.org_id,
    webhookId: wh.id,
    deliveryId,
    event: delivery.event,
    payload: delivery.payload,
  });
  await enqueue(QUEUES.webhooks, job);
  return c.json({ queued: true, delivery_id: deliveryId, webhook_id: wh.id });
});

// Delivery log for a webhook
webhooks.get("/v1/webhooks/:id/deliveries", requireAuth(), requireScope("webhooks:manage"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const wh = (await db.select().from(schema.webhooks).where(eq(schema.webhooks.id, id)).limit(1))[0];
  if (!wh || wh.org_id !== p.org_id || (p.pod_id != null && wh.pod_id !== p.pod_id)) throw Errors.notFound("Webhook not found");
  const rows = await db
    .select()
    .from(schema.webhook_deliveries)
    .where(eq(schema.webhook_deliveries.webhook_id, id))
    .orderBy(desc(schema.webhook_deliveries.created_at))
    .limit(100);
  return c.json({ items: rows, total: rows.length });
});
