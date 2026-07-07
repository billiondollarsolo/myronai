import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { CreatePodSchema } from "@myronai/contracts";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { requireAuth, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";

type Vars = { principal: AuthPrincipal };
export const pods = new Hono<{ Variables: Vars }>();

/** Pod management is an org-level operation; a pod-scoped key can't manage pods. */
function assertOrgLevel(p: AuthPrincipal) {
  if (p.pod_id != null) throw Errors.forbidden("Pod-scoped credentials cannot manage pods");
}

function serialize(row: typeof schema.pods.$inferSelect) {
  return {
    id: row.id,
    org_id: row.org_id,
    name: row.name,
    key_prefix: row.key_prefix,
    created_at: row.created_at.toISOString(),
  };
}

// GET /v1/pods — list pods in the org.
pods.get("/v1/pods", requireAuth(), requireScope("settings:manage"), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const rows = await db
    .select()
    .from(schema.pods)
    .where(eq(schema.pods.org_id, p.org_id))
    .orderBy(desc(schema.pods.created_at));
  return c.json({ items: rows.map(serialize), total: rows.length });
});

// POST /v1/pods — create a pod (tenant).
pods.post("/v1/pods", requireAuth(), requireScope("settings:manage"), zValidator("json", CreatePodSchema), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const body = c.req.valid("json");
  const [created] = await db
    .insert(schema.pods)
    .values({ id: `pod_${randomId().slice(0, 20)}`, org_id: p.org_id, name: body.name, key_prefix: body.key_prefix ?? null })
    .returning();
  return c.json(serialize(created!), 201);
});

// GET /v1/pods/:id
pods.get("/v1/pods/:id", requireAuth(), requireScope("settings:manage"), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const row = (await db.select().from(schema.pods).where(and(eq(schema.pods.id, c.req.param("id")), eq(schema.pods.org_id, p.org_id))).limit(1))[0];
  if (!row) throw Errors.notFound("Pod not found");
  return c.json(serialize(row));
});

// DELETE /v1/pods/:id — cascades to the pod's inboxes + keys (FK ON DELETE CASCADE).
pods.delete("/v1/pods/:id", requireAuth(), requireScope("settings:manage"), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  await db.delete(schema.pods).where(and(eq(schema.pods.id, c.req.param("id")), eq(schema.pods.org_id, p.org_id)));
  return c.json({ deleted: true, id: c.req.param("id") });
});
