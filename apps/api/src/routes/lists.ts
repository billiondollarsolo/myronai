import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { entryType } from "@myronai/core";
import { requireAuth, requireScope, checkInboxAccess, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";

type Vars = { principal: AuthPrincipal };
export const lists = new Hono<{ Variables: Vars }>();

const DIRECTIONS = ["send", "receive", "reply"] as const;
const TYPES = ["allow", "block"] as const;

function parseParams(c: { req: { param: (k: string) => string } }) {
  const direction = c.req.param("direction");
  const type = c.req.param("type");
  if (!DIRECTIONS.includes(direction as never)) throw Errors.validation(`direction must be one of ${DIRECTIONS.join("|")}`);
  if (!TYPES.includes(type as never)) throw Errors.validation(`type must be one of ${TYPES.join("|")}`);
  return { direction: direction as (typeof DIRECTIONS)[number], type: type as (typeof TYPES)[number] };
}

const CreateEntrySchema = z.object({ entry: z.string().min(1), reason: z.string().optional() });

async function listEntries(orgId: string, inboxId: string | null, direction: string, type: string) {
  return db
    .select()
    .from(schema.list_entries)
    .where(
      and(
        eq(schema.list_entries.org_id, orgId),
        inboxId ? eq(schema.list_entries.inbox_id, inboxId) : isNull(schema.list_entries.inbox_id),
        eq(schema.list_entries.direction, direction as "send"),
        eq(schema.list_entries.type, type as "allow"),
      ),
    )
    .orderBy(desc(schema.list_entries.created_at));
}

async function createEntry(orgId: string, inboxId: string | null, direction: string, type: string, entry: string, reason?: string) {
  const id = `lst_${randomId().slice(0, 20)}`;
  const [row] = await db
    .insert(schema.list_entries)
    .values({
      id,
      org_id: orgId,
      inbox_id: inboxId,
      direction: direction as "send",
      type: type as "allow",
      entry: entry.toLowerCase(),
      entry_type: entryType(entry),
      reason: reason ?? null,
    })
    .onConflictDoNothing()
    .returning();
  // If conflict (already exists), fetch the existing row.
  if (!row) {
    const existing = await listEntries(orgId, inboxId, direction, type);
    return existing.find((e) => e.entry === entry.toLowerCase())!;
  }
  return row;
}

// ── org-scoped ──────────────────────────────────────────────────────────────
// Org-level lists are not pod-partitioned; a pod-scoped key must use the
// inbox-scoped routes below (which enforce pod via checkInboxAccess).
function assertOrgLevel(p: AuthPrincipal) {
  if (p.pod_id != null) throw Errors.forbidden("Pod-scoped keys manage lists at the inbox scope, not org level");
}

lists.get("/v1/lists/:direction/:type", requireAuth(), requireScope("lists:manage"), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const { direction, type } = parseParams(c);
  const rows = await listEntries(p.org_id, null, direction, type);
  return c.json({ items: rows, total: rows.length });
});

lists.post("/v1/lists/:direction/:type", requireAuth(), requireScope("lists:manage"), zValidator("json", CreateEntrySchema), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const { direction, type } = parseParams(c);
  const body = c.req.valid("json");
  const row = await createEntry(p.org_id, null, direction, type, body.entry, body.reason);
  return c.json(row, 201);
});

lists.delete("/v1/lists/:direction/:type/:id", requireAuth(), requireScope("lists:manage"), async (c) => {
  const p = c.get("principal")!;
  assertOrgLevel(p);
  const id = c.req.param("id");
  await db.delete(schema.list_entries).where(and(eq(schema.list_entries.id, id), eq(schema.list_entries.org_id, p.org_id)));
  return c.json({ deleted: true, id });
});

// ── inbox-scoped ──────────────────────────────────────────────────────────────
lists.get("/v1/inboxes/:inboxId/lists/:direction/:type", requireAuth(), requireScope("lists:manage"), async (c) => {
  const p = c.get("principal")!;
  const inboxId = c.req.param("inboxId");
  const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, inboxId)).limit(1))[0];
  if (!inbox) throw Errors.notFound("Inbox not found");
  await checkInboxAccess(p, inbox.org_id, inbox.id);
  const { direction, type } = parseParams(c);
  const rows = await listEntries(p.org_id, inboxId, direction, type);
  return c.json({ items: rows, total: rows.length });
});

lists.post("/v1/inboxes/:inboxId/lists/:direction/:type", requireAuth(), requireScope("lists:manage"), zValidator("json", CreateEntrySchema), async (c) => {
  const p = c.get("principal")!;
  const inboxId = c.req.param("inboxId");
  const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, inboxId)).limit(1))[0];
  if (!inbox) throw Errors.notFound("Inbox not found");
  await checkInboxAccess(p, inbox.org_id, inbox.id);
  const { direction, type } = parseParams(c);
  const body = c.req.valid("json");
  const row = await createEntry(p.org_id, inboxId, direction, type, body.entry, body.reason);
  return c.json(row, 201);
});

lists.delete("/v1/inboxes/:inboxId/lists/:direction/:type/:id", requireAuth(), requireScope("lists:manage"), async (c) => {
  const p = c.get("principal")!;
  const inboxId = c.req.param("inboxId");
  const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, inboxId)).limit(1))[0];
  if (!inbox) throw Errors.notFound("Inbox not found");
  await checkInboxAccess(p, inbox.org_id, inbox.id); // enforces pod
  const id = c.req.param("id");
  // Scope the delete to this inbox's entries so an id from another inbox/pod can't be removed.
  await db
    .delete(schema.list_entries)
    .where(and(eq(schema.list_entries.id, id), eq(schema.list_entries.org_id, p.org_id), eq(schema.list_entries.inbox_id, inboxId)));
  return c.json({ deleted: true, id });
});
