import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { assertRole, canManageAgent, requireAuth, requireHuman, requireRole, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { auditFromPrincipal } from "../lib/audit.js";

type Vars = { principal: AuthPrincipal };
export const agents = new Hono<{ Variables: Vars }>();

const CreateAgentSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  default_inbox_id: z.string().optional(),
  status: z.enum(["active", "paused", "disabled"]).default("active"),
});

// GET /v1/agents
agents.get("/v1/agents", requireAuth(), async (c) => {
  const p = c.get("principal")!;
  const rows = await db
    .select()
    .from(schema.agents)
    .where(eq(schema.agents.org_id, p.org_id))
    .orderBy(desc(schema.agents.created_at));
  // API keys can only see their own agent (or all for admin-scoped)
  const visible = p.type === "api_key" && p.agent_id ? rows.filter((r) => r.id === p.agent_id) : rows;
  return c.json({ items: visible, total: visible.length });
});

// GET /v1/agents/:id
agents.get("/v1/agents/:id", requireAuth(), async (c) => {
  const p = c.get("principal")!;
  const rows = await db.select().from(schema.agents).where(eq(schema.agents.id, c.req.param("id"))).limit(1);
  const agent = rows[0];
  if (!agent) throw Errors.notFound("Agent not found");
  if (agent.org_id !== p.org_id) throw Errors.forbidden();
  if (p.type === "api_key" && p.agent_id && p.agent_id !== agent.id) throw Errors.forbidden();

  // Include inboxes + active policy for context
  const inboxRows = await db
    .select()
    .from(schema.inboxes)
    .where(and(eq(schema.inboxes.org_id, p.org_id), eq(schema.inboxes.agent_id, agent.id)));
  const policyRows = await db
    .select()
    .from(schema.approval_policies)
    .where(and(eq(schema.approval_policies.org_id, p.org_id), eq(schema.approval_policies.agent_id, agent.id)));

  return c.json({ ...agent, inboxes: inboxRows, policies: policyRows });
});

// POST /v1/agents (global admin). Auto-creates a mailbox + API key.
agents.post("/v1/agents", requireAuth(), requireRole("owner", "admin"), zValidator("json", CreateAgentSchema), async (c) => {
  const p = c.get("principal")!;
  const body = c.req.valid("json");
  const agentId = `agent_${randomId().slice(0, 20)}`;
  const [created] = await db
    .insert(schema.agents)
    .values({
      id: agentId,
      org_id: p.org_id,
      name: body.name,
      description: body.description ?? null,
      default_inbox_id: body.default_inbox_id ?? null,
      status: body.status,
      slug: body.name.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40),
    })
    .returning();

  // Auto-create a mailbox for this agent
  const domainRows = await db.select().from(schema.domains).where(and(eq(schema.domains.org_id, p.org_id), eq(schema.domains.is_default, true))).limit(1);
  const domain = domainRows[0] ?? (await db.select().from(schema.domains).where(eq(schema.domains.org_id, p.org_id)).limit(1))[0];
  let mailbox: { id: string; email_address: string } | null = null;
  if (domain) {
    const localPart = body.name.toLowerCase().replace(/[^a-z0-9]/g, "-").slice(0, 30);
    const emailAddr = `${localPart}@${domain.name}`;
    const mailboxId = `inbox_${randomId().slice(0, 20)}`;
    await db.insert(schema.inboxes).values({
      id: mailboxId,
      org_id: p.org_id,
      domain_id: domain.id,
      email_address: emailAddr,
      local_part: localPart,
      agent_id: agentId,
      type: "agent",
      display_name: body.name,
    });
    await db.insert(schema.mailbox_aliases).values({
      id: `al_${randomId().slice(0, 20)}`,
      org_id: p.org_id,
      mailbox_id: mailboxId,
      email_address: emailAddr,
      domain_id: domain.id,
      type: "primary",
    });
    // Link default inbox
    await db.update(schema.agents).set({ default_inbox_id: mailboxId }).where(eq(schema.agents.id, agentId));
    mailbox = { id: mailboxId, email_address: emailAddr };
  }

  // Auto-generate an API key with the agent role preset
  const { generateApiKey } = await import("@myronai/config");
  const { resolveScopes } = await import("@myronai/contracts");
  const { key, prefix, hash } = generateApiKey();
  const fingerprint = key.slice(-4);
  const scopes = resolveScopes(["agent"]);
  const keyId = `key_${randomId().slice(0, 20)}`;
  await db.insert(schema.api_keys).values({
    id: keyId,
    org_id: p.org_id,
    name: `${body.name} (auto)`,
    key_hash: hash,
    prefix,
    fingerprint,
    scopes,
    role: "agent",
    inbox_ids: mailbox ? [mailbox.id] : null,
    agent_id: agentId,
    created_by: p.id,
  });

  await auditFromPrincipal(p, "agent.create", "agent", agentId, { name: body.name });
  return c.json({
    agent: created,
    mailbox,
    api_key: { id: keyId, key, prefix, scopes, role: "agent", fingerprint },
  }, 201);
});

// PATCH /v1/agents/:id (admin)
agents.patch(
  "/v1/agents/:id",
  requireAuth(),
  requireHuman(),
  zValidator("json", CreateAgentSchema.partial()),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    if (!canManageAgent(p, id)) throw Errors.forbidden("You can't manage this agent");
    const body = c.req.valid("json");
    const [updated] = await db
      .update(schema.agents)
      .set({
        ...(body.name ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.default_inbox_id !== undefined ? { default_inbox_id: body.default_inbox_id } : {}),
        ...(body.status ? { status: body.status } : {}),
      })
      .where(and(eq(schema.agents.id, c.req.param("id")), eq(schema.agents.org_id, p.org_id)))
      .returning();
    if (!updated) throw Errors.notFound("Agent not found");
    return c.json(updated);
  },
);

// DELETE /v1/agents/:id (admin or agent_admin for this agent)
agents.delete("/v1/agents/:id", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  if (!canManageAgent(p, id)) throw Errors.forbidden("You can't manage this agent");
  const [deleted] = await db
    .delete(schema.agents)
    .where(and(eq(schema.agents.id, id), eq(schema.agents.org_id, p.org_id)))
    .returning({ id: schema.agents.id });
  if (!deleted) throw Errors.notFound("Agent not found");
  await auditFromPrincipal(p, "agent.delete", "agent", id); return c.json({ deleted: true, id });
});
