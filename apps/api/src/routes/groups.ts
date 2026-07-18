import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { requireAuth, requireRole, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";

type Vars = { principal: AuthPrincipal };
export const groups = new Hono<{ Variables: Vars }>();

// GET /v1/admin/groups
groups.get("/v1/admin/groups", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const rows = await db
    .select({
      id: schema.mail_groups.id,
      name: schema.mail_groups.name,
      mailbox_id: schema.mail_groups.mailbox_id,
      distribution_mode: schema.mail_groups.distribution_mode,
      created_at: schema.mail_groups.created_at,
    })
    .from(schema.mail_groups)
    .where(eq(schema.mail_groups.org_id, p.org_id))
    .orderBy(desc(schema.mail_groups.created_at));

  // Attach member count + mailbox address
  const memberCounts = await db.select().from(schema.mail_group_members).where(eq(schema.mail_group_members.org_id, p.org_id));
  const mailboxIds = [...new Set(rows.map((g) => g.mailbox_id))];
  const mailboxes = mailboxIds.length
    ? await db.select({ id: schema.inboxes.id, email_address: schema.inboxes.email_address }).from(schema.inboxes).where(eq(schema.inboxes.org_id, p.org_id))
    : [];

  const items = rows.map((g) => ({
    ...g,
    member_count: memberCounts.filter((m) => m.group_id === g.id).length,
    email_address: mailboxes.find((m) => m.id === g.mailbox_id)?.email_address ?? null,
  }));
  return c.json({ items, total: items.length });
});

// POST /v1/admin/groups
groups.post(
  "/v1/admin/groups",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      name: z.string().min(1),
      email_address: z.string().email(),
      domain_id: z.string(),
      distribution_mode: z.enum(["shared", "forward", "both"]).default("shared"),
      members: z.array(z.object({ user_id: z.string(), role: z.enum(["member", "manager"]).default("member") })).default([]),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");

    // Domain must belong to caller's org (prevent cross-tenant address bind).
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

    // Check address uniqueness
    const existing = await db.select({ id: schema.inboxes.id }).from(schema.inboxes).where(eq(schema.inboxes.email_address, body.email_address.toLowerCase())).limit(1);
    if (existing[0]) throw Errors.conflict("Email address already in use");

    // Create the shared/group mailbox
    const localPart = body.email_address.split("@")[0]!;
    const mailboxId = `inbox_${randomId().slice(0, 20)}`;
    await db.insert(schema.inboxes).values({
      id: mailboxId,
      org_id: p.org_id,
      domain_id: body.domain_id,
      email_address: body.email_address.toLowerCase(),
      local_part: localPart,
      type: "group",
      display_name: body.name,
    });

    // Create the primary alias
    await db.insert(schema.mailbox_aliases).values({
      id: `al_${randomId().slice(0, 20)}`,
      org_id: p.org_id,
      mailbox_id: mailboxId,
      email_address: body.email_address.toLowerCase(),
      domain_id: body.domain_id,
      type: "primary",
    });

    // Create the group
    const groupId = `grp_${randomId().slice(0, 20)}`;
    const [group] = await db.insert(schema.mail_groups).values({
      id: groupId,
      org_id: p.org_id,
      name: body.name,
      mailbox_id: mailboxId,
      distribution_mode: body.distribution_mode,
    }).returning();

    // Link inbox.group_id
    await db.update(schema.inboxes).set({ group_id: groupId }).where(eq(schema.inboxes.id, mailboxId));

    // Add members
    for (const member of body.members) {
      await db.insert(schema.mail_group_members).values({
        id: `mgm_${randomId().slice(0, 20)}`,
        org_id: p.org_id,
        group_id: groupId,
        user_id: member.user_id,
        role: member.role,
      });
    }

    return c.json({ ...group, mailbox_id: mailboxId, email_address: body.email_address }, 201);
  },
);

// GET /v1/admin/groups/:id
groups.get("/v1/admin/groups/:id", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const [group] = await db.select().from(schema.mail_groups).where(and(eq(schema.mail_groups.id, id), eq(schema.mail_groups.org_id, p.org_id))).limit(1);
  if (!group) throw Errors.notFound("Group not found");
  const members = await db.select().from(schema.mail_group_members).where(eq(schema.mail_group_members.group_id, id));
  const [mailbox] = await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, group.mailbox_id)).limit(1);
  return c.json({ ...group, members, mailbox });
});

// DELETE /v1/admin/groups/:id
groups.delete("/v1/admin/groups/:id", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const [group] = await db.select().from(schema.mail_groups).where(and(eq(schema.mail_groups.id, id), eq(schema.mail_groups.org_id, p.org_id))).limit(1);
  if (!group) throw Errors.notFound("Group not found");
  // Delete the group (cascades to members). The mailbox + aliases are separate —
  // delete the mailbox too. Reap object storage before cascade drops the keys.
  const { deleteStorageForInboxes } = await import("../lib/storage-gc.js");
  await deleteStorageForInboxes([group.mailbox_id]);
  await db.delete(schema.mail_groups).where(eq(schema.mail_groups.id, id));
  await db.delete(schema.inboxes).where(eq(schema.inboxes.id, group.mailbox_id));
  return c.json({ deleted: true });
});

// POST /v1/admin/groups/:id/members
groups.post(
  "/v1/admin/groups/:id/members",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator("json", z.object({ user_id: z.string(), role: z.enum(["member", "manager"]).default("member") })),
  async (c) => {
    const p = c.get("principal")!;
    const groupId = c.req.param("id");
    const body = c.req.valid("json");
    // Cross-org isolation: group must belong to the caller's org.
    const [group] = await db
      .select()
      .from(schema.mail_groups)
      .where(and(eq(schema.mail_groups.id, groupId), eq(schema.mail_groups.org_id, p.org_id)))
      .limit(1);
    if (!group) throw Errors.notFound("Group not found");
    const [member] = await db.insert(schema.mail_group_members).values({
      id: `mgm_${randomId().slice(0, 20)}`,
      org_id: p.org_id,
      group_id: groupId,
      user_id: body.user_id,
      role: body.role,
    }).returning();
    return c.json(member, 201);
  },
);

// DELETE /v1/admin/groups/:id/members/:userId
groups.delete("/v1/admin/groups/:id/members/:userId", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const groupId = c.req.param("id");
  const userId = c.req.param("userId");
  const [group] = await db
    .select()
    .from(schema.mail_groups)
    .where(and(eq(schema.mail_groups.id, groupId), eq(schema.mail_groups.org_id, p.org_id)))
    .limit(1);
  if (!group) throw Errors.notFound("Group not found");
  await db
    .delete(schema.mail_group_members)
    .where(
      and(
        eq(schema.mail_group_members.group_id, groupId),
        eq(schema.mail_group_members.user_id, userId),
        eq(schema.mail_group_members.org_id, p.org_id),
      ),
    );
  return c.json({ deleted: true });
});
