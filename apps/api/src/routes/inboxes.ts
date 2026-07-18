import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, eq, isNull, ne } from "drizzle-orm";
import { CreateInboxSchema, PatchInboxSchema } from "@myronai/contracts";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { assertQuota, recordUsage, QuotaExceededError } from "@myronai/core";
import { checkInboxAccess, requireAuth, requireHuman, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { ApiError, Errors } from "../lib/errors.js";
import { beginIdempotent, recordIdempotent } from "../lib/idempotency.js";
import { buildEmailAddress, randomLocalPart } from "@myronai/core";

type Vars = { principal: AuthPrincipal };
export const inboxes = new Hono<{ Variables: Vars }>();

// GET /v1/inboxes — list inboxes visible to the principal.
//
// Scoping rules:
//   • Personal mailboxes (type = 'personal') are ALWAYS scoped to the
//     logged-in user — you only see your own "you@..." inbox, even as an
//     admin/owner. Other users' auto-provisioned personal mailboxes never
//     appear in the list (this was the "auth provd" leak).
//   • Non-personal mailboxes (agent / group / shared / catch-all) remain
//     org-wide and are narrowed by `principal.inbox_ids` for members/API keys.
//   • API keys keep their existing inbox_ids contract unchanged; the
//     per-user personal scoping only applies to human sessions.
inboxes.get("/v1/inboxes", requireAuth(), requireScope("inbox:read"), async (c) => {
  const p = c.get("principal")!;

  // My own personal mailboxes (humans only; an API key has no user identity).
  const personalRows =
    p.type === "user"
      ? await db
          .select()
          .from(schema.inboxes)
          .where(
            and(
              eq(schema.inboxes.org_id, p.org_id),
              eq(schema.inboxes.type, "personal"),
              eq(schema.inboxes.user_id, p.id),
            ),
          )
      : [];

  // Everything that isn't a personal mailbox — still org-wide.
  const sharedRows = await db
    .select()
    .from(schema.inboxes)
    .where(
      and(eq(schema.inboxes.org_id, p.org_id), ne(schema.inboxes.type, "personal")),
    );

  // Combine, then apply the inbox_ids restriction for members / API keys.
  // (Admins/owners have inbox_ids === null → unrestricted on the shared set,
  // and they always see their own personal rows.)
  let visible = [...personalRows, ...sharedRows];
  if (p.inbox_ids !== null) {
    const allowed = new Set(p.inbox_ids);
    visible = visible.filter((r) => allowed.has(r.id));
  }
  // Pod (tenant) isolation: a pod-scoped principal only sees its pod's inboxes.
  if (p.pod_id != null) {
    visible = visible.filter((r) => r.pod_id === p.pod_id);
  }

  // Stable ordering: personal first, then by email address.
  visible.sort((a, b) => {
    if (a.type === "personal" && b.type !== "personal") return -1;
    if (a.type !== "personal" && b.type === "personal") return 1;
    return a.email_address.localeCompare(b.email_address);
  });

  return c.json({ items: visible, total: visible.length });
});

// GET /v1/inboxes/:id
inboxes.get("/v1/inboxes/:id", requireAuth(), requireScope("inbox:read"), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  return c.json(inbox);
});

// POST /v1/inboxes — create (idempotent via Idempotency-Key)
inboxes.post(
  "/v1/inboxes",
  requireAuth(),
  requireScope("inbox:write"),
  zValidator("json", CreateInboxSchema),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");

    // Idempotency
    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      const gate = await beginIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    // Resolve domain — always org-scoped so a caller cannot bind an address on
    // another org's domain (cross-tenant inbound hijack).
    let domain;
    if (body.domain_id) {
      const d = await db
        .select()
        .from(schema.domains)
        .where(and(eq(schema.domains.id, body.domain_id), eq(schema.domains.org_id, p.org_id)))
        .limit(1);
      domain = d[0];
      if (!domain) throw Errors.notFound("Domain not found");
    } else {
      const d = await db
        .select()
        .from(schema.domains)
        .where(and(eq(schema.domains.org_id, p.org_id), eq(schema.domains.is_default, true)))
        .limit(1);
      domain = d[0] ?? (await db.select().from(schema.domains).where(eq(schema.domains.org_id, p.org_id)).limit(1))[0];
    }
    if (!domain) throw Errors.validation("No domain configured for this organization");

    const localPart = body.local_part ?? randomLocalPart();
    // Uniqueness check
    const existing = await db
      .select({ id: schema.inboxes.id })
      .from(schema.inboxes)
      .where(eq(schema.inboxes.email_address, buildEmailAddress(localPart, domain.name)))
      .limit(1);
    if (existing[0]) throw Errors.conflict("Inbox address already exists");

    // Quota check (no-op for orgs without a plan)
    try {
      await assertQuota(p.org_id, "inbox_created");
    } catch (e) {
      if (e instanceof QuotaExceededError) throw Errors.rateLimited(`Inbox quota exceeded (${e.used}/${e.limit})`);
      throw e;
    }

    const id = `inbox_${randomId().slice(0, 20)}`;
    const email = buildEmailAddress(localPart, domain.name);
    const [created] = await db
      .insert(schema.inboxes)
      .values({
        id,
        org_id: p.org_id,
        // Pod: a pod-scoped key creates in its own pod; an org-level principal
        // may target a pod explicitly via body.pod_id.
        pod_id: p.pod_id ?? body.pod_id ?? null,
        domain_id: domain.id,
        email_address: email,
        local_part: localPart,
        agent_id: body.agent_id ?? null,
        display_name: body.display_name ?? null,
        forwarding_to: body.forwarding_to ?? [],
        allow_list: body.allow_list ?? [],
        block_list: body.block_list ?? [],
        retention_days: body.retention_days ?? null,
        metadata: body.metadata ?? {},
      })
      .returning();

    // Record usage for quota metering
    await recordUsage(p.org_id, "inbox_created").catch(() => {});

    const response = serializeInbox(created!);
    if (idempKey) await recordIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body }, 200, response);
    return c.json(response, 201);
  },
);

// DELETE /v1/inboxes/:id
inboxes.delete("/v1/inboxes/:id", requireAuth(), requireScope("inbox:delete"), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  const { deleteStorageForInboxes } = await import("../lib/storage-gc.js");
  await deleteStorageForInboxes([inbox.id]);
  await db.delete(schema.inboxes).where(eq(schema.inboxes.id, inbox.id));
  return c.json({ deleted: true, id: inbox.id });
});

// PATCH /v1/inboxes/:id — update mutable fields (forwarding/allow/block/retention/display_name)
inboxes.patch(
  "/v1/inboxes/:id",
  requireAuth(),
  requireScope("inbox:write"),
  zValidator("json", PatchInboxSchema),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    const body = c.req.valid("json");
    const [updated] = await db
      .update(schema.inboxes)
      .set({
        ...(body.display_name !== undefined ? { display_name: body.display_name } : {}),
        ...(body.forwarding_to !== undefined ? { forwarding_to: body.forwarding_to } : {}),
        ...(body.allow_list !== undefined ? { allow_list: body.allow_list } : {}),
        ...(body.block_list !== undefined ? { block_list: body.block_list } : {}),
        ...(body.retention_days !== undefined ? { retention_days: body.retention_days } : {}),
        ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
      })
      .where(eq(schema.inboxes.id, inbox.id))
      .returning();
    return c.json(updated);
  },
);

// ── Aliases ────────────────────────────────────────────────────────────────

// GET /v1/inboxes/:id/aliases
inboxes.get("/v1/inboxes/:id/aliases", requireAuth(), requireScope("inbox:read"), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  const aliases = await db
    .select()
    .from(schema.mailbox_aliases)
    .where(eq(schema.mailbox_aliases.mailbox_id, inbox.id));
  return c.json({ items: aliases, total: aliases.length });
});

// POST /v1/inboxes/:id/aliases
inboxes.post(
  "/v1/inboxes/:id/aliases",
  requireAuth(),
  requireHuman(),
  zValidator("json", z.object({ email_address: z.string().email(), domain_id: z.string() })),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    const body = c.req.valid("json");

    // Org-scope domain + email domain match (same class as inbox/group bind guards).
    const domainRows = await db
      .select()
      .from(schema.domains)
      .where(and(eq(schema.domains.id, body.domain_id), eq(schema.domains.org_id, p.org_id)))
      .limit(1);
    const domain = domainRows[0];
    if (!domain) throw Errors.notFound("Domain not found");
    const emailDomain = body.email_address.toLowerCase().split("@")[1];
    if (emailDomain !== domain.name.toLowerCase()) {
      throw Errors.validation(`email_address domain must match domain ${domain.name}`);
    }

    // Check uniqueness
    const existing = await db
      .select({ id: schema.mailbox_aliases.id })
      .from(schema.mailbox_aliases)
      .where(eq(schema.mailbox_aliases.email_address, body.email_address.toLowerCase()))
      .limit(1);
    if (existing[0]) throw Errors.conflict("Email address already in use");

    const [alias] = await db
      .insert(schema.mailbox_aliases)
      .values({
        id: `al_${randomId().slice(0, 20)}`,
        org_id: p.org_id,
        mailbox_id: inbox.id,
        email_address: body.email_address.toLowerCase(),
        domain_id: body.domain_id,
        type: "alias",
      })
      .returning();
    return c.json(alias, 201);
  },
);

// DELETE /v1/inboxes/:id/aliases/:aliasId
inboxes.delete("/v1/inboxes/:id/aliases/:aliasId", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const inbox = await loadInbox(c.req.param("id"), p);
  const aliasId = c.req.param("aliasId");
  await db
    .delete(schema.mailbox_aliases)
    .where(
      and(
        eq(schema.mailbox_aliases.id, aliasId),
        eq(schema.mailbox_aliases.mailbox_id, inbox.id),
        eq(schema.mailbox_aliases.type, "alias"), // can't delete primary
      ),
    );
  return c.json({ deleted: true });
});

// ── helpers ──────────────────────────────────────────────────────────────
export async function loadInbox(id: string, p: AuthPrincipal): Promise<typeof schema.inboxes.$inferSelect> {
  const rows = await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, id)).limit(1);
  const inbox = rows[0];
  if (!inbox) throw Errors.notFound("Inbox not found");
  await checkInboxAccess(p, inbox.org_id, inbox.id);
  return inbox;
}

export function serializeInbox(row: typeof schema.inboxes.$inferSelect) {
  return {
    id: row.id,
    org_id: row.org_id,
    pod_id: row.pod_id,
    domain_id: row.domain_id,
    email_address: row.email_address,
    local_part: row.local_part,
    agent_id: row.agent_id,
    display_name: row.display_name,
    forwarding_to: row.forwarding_to,
    allow_list: row.allow_list,
    block_list: row.block_list,
    retention_days: row.retention_days,
    created_at: row.created_at.toISOString(),
  };
}
