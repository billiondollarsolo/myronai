import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { checkInboxAccess, requireAuth, requireScope, requireHuman, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { loadInbox } from "./inboxes.js";

type Vars = { principal: AuthPrincipal };
export const labels = new Hono<{ Variables: Vars }>();

// GET /v1/inboxes/:id/labels — list label definitions for an inbox
labels.get("/v1/inboxes/:id/labels", requireAuth(), requireScope("labels:read"), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  await checkInboxAccess(p, inbox.org_id, inbox.id);
  const rows = await db
    .select()
    .from(schema.labels)
    .where(eq(schema.labels.inbox_id, inbox.id));
  return c.json({ items: rows, total: rows.length });
});

// POST /v1/inboxes/:id/labels — create a label
labels.post(
  "/v1/inboxes/:id/labels",
  requireAuth(),
  requireScope("labels:write"),
  zValidator("json", z.object({ name: z.string().min(1), color: z.string().optional() })),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    await checkInboxAccess(p, inbox.org_id, inbox.id);
    const body = c.req.valid("json");
    const id = `lbl_${randomId().slice(0, 16)}`;
    const [created] = await db
      .insert(schema.labels)
      .values({
        id,
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        name: body.name,
        color: body.color ?? "#6b7280",
      })
      .returning();
    return c.json(created, 201);
  },
);

// PATCH /v1/inboxes/:id/labels/:labelId — update name/color
labels.patch(
  "/v1/inboxes/:id/labels/:labelId",
  requireAuth(),
  requireScope("labels:write"),
  zValidator("json", z.object({ name: z.string().min(1).optional(), color: z.string().optional() })),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    await checkInboxAccess(p, inbox.org_id, inbox.id);
    const body = c.req.valid("json");
    const [updated] = await db
      .update(schema.labels)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
      })
      .where(and(eq(schema.labels.id, c.req.param("labelId")), eq(schema.labels.inbox_id, inbox.id)))
      .returning();
    if (!updated) throw Errors.notFound("Label not found");
    return c.json(updated);
  },
);

// DELETE /v1/inboxes/:id/labels/:labelId — delete a label
labels.delete("/v1/inboxes/:id/labels/:labelId", requireAuth(), requireScope("labels:write"), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  await checkInboxAccess(p, inbox.org_id, inbox.id);
  await db
    .delete(schema.labels)
    .where(and(eq(schema.labels.id, c.req.param("labelId")), eq(schema.labels.inbox_id, inbox.id)));
  return c.json({ deleted: true, id: c.req.param("labelId") });
});
