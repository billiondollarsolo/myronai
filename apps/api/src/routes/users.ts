import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId, randomToken } from "@myronai/config";
import { requireAuth, requireRole, assertRole, canManageAgent, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { auditFromPrincipal } from "../lib/audit.js";

type Vars = { principal: AuthPrincipal };
export const users = new Hono<{ Variables: Vars }>();

// ── types ──────────────────────────────────────────────────────────────────
const RoleSchema = z.enum(["owner", "admin", "member"]);
const AgentRoleSchema = z.enum(["agent_admin", "approver", "viewer"]);

// ── GET /v1/admin/users — list users (owner/admin) ─────────────────────────
users.get("/v1/admin/users", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const userRows = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      image: schema.users.image,
      role: schema.users.role,
      createdAt: schema.users.createdAt,
      org_id: schema.users.org_id,
    })
    .from(schema.users)
    .where(eq(schema.users.org_id, p.org_id))
    .orderBy(desc(schema.users.createdAt));

  // Attach agent assignments for each user
  const allAssignments = await db
    .select()
    .from(schema.user_agent_roles)
    .where(eq(schema.user_agent_roles.org_id, p.org_id));

  const items = userRows.map((u) => ({
    ...u,
    agent_roles: allAssignments
      .filter((a) => a.user_id === u.id)
      .map((a) => ({ agent_id: a.agent_id, role: a.role })),
  }));

  return c.json({ items, total: items.length });
});

// ── POST /v1/admin/users — admin creates a user directly ───────────────────
users.post(
  "/v1/admin/users",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      email: z.string().email(),
      password: z.string().min(8),
      name: z.string().min(1),
      role: RoleSchema.default("member"),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");

    // Check email uniqueness
    const existing = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, body.email))
      .limit(1);
    if (existing[0]) throw Errors.conflict("Email already registered");

    // Create via better-auth so password hashing is handled correctly
    const { auth } = await import("../lib/auth-config.js");
    try {
      const res = await auth.api.signUpEmail({
        body: { email: body.email, password: body.password, name: body.name },
      });
      const userId = (res as { user?: { id?: string } })?.user?.id;
      if (!userId) throw Errors.internal("User creation failed");

      // Set org_id + role
      await db
        .update(schema.users)
        .set({ org_id: p.org_id, role: body.role })
        .where(eq(schema.users.id, userId));

      return c.json({ id: userId, email: body.email, name: body.name, role: body.role }, 201);
    } catch {
      throw Errors.internal("Failed to create user");
    }
  },
);

// ── POST /v1/admin/users/invite — generate an invite link ──────────────────
users.post(
  "/v1/admin/users/invite",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator("json", z.object({ email: z.string().email(), role: RoleSchema.default("member") })),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    const token = randomToken(32);

    // Store the invite as a verification record (better-auth's table)
    // with a 7-day expiry. The signup flow checks for a valid invite.
    await db.insert(schema.verifications).values({
      id: `inv_${randomId().slice(0, 20)}`,
      identifier: `invite:${body.email}`,
      value: JSON.stringify({ token, role: body.role, org_id: p.org_id }),
      expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    });

    const inviteUrl = `${process.env.WEB_URL ?? "http://localhost:9556"}/login?invite=${token}&email=${encodeURIComponent(body.email)}`;
    return c.json({ invite_url: inviteUrl, email: body.email, role: body.role, expires_in_days: 7 });
  },
);

// ── PATCH /v1/admin/users/:id — change role ────────────────────────────────
users.patch(
  "/v1/admin/users/:id",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator("json", z.object({ role: RoleSchema.optional(), name: z.string().optional() })),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    const body = c.req.valid("json");

    // Only owners can promote to owner
    if (body.role === "owner" && p.user_role !== "owner") {
      throw Errors.forbidden("Only owners can assign the owner role");
    }

    const [updated] = await db
      .update(schema.users)
      .set({
        ...(body.role ? { role: body.role } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
      })
      .where(and(eq(schema.users.id, id), eq(schema.users.org_id, p.org_id)))
      .returning({ id: schema.users.id, email: schema.users.email, role: schema.users.role, name: schema.users.name });
    if (!updated) throw Errors.notFound("User not found");
    await auditFromPrincipal(p, "user.role_change", "user", id, { role: body.role });
    return c.json(updated);
  },
);

// ── POST /v1/admin/users/:id/agent-roles — assign agent role ───────────────
users.post(
  "/v1/admin/users/:id/agent-roles",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator("json", z.object({ agent_id: z.string(), role: AgentRoleSchema.default("viewer") })),
  async (c) => {
    const p = c.get("principal")!;
    const userId = c.req.param("id");
    const body = c.req.valid("json");

    // Verify the agent exists in the org
    const agent = await db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.id, body.agent_id), eq(schema.agents.org_id, p.org_id)))
      .limit(1);
    if (!agent[0]) throw Errors.notFound("Agent not found");

    // Verify target user is in the org
    const targetUser = await db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(and(eq(schema.users.id, userId), eq(schema.users.org_id, p.org_id)))
      .limit(1);
    if (!targetUser[0]) throw Errors.notFound("User not found");

    const [assignment] = await db
      .insert(schema.user_agent_roles)
      .values({
        id: `uar_${randomId().slice(0, 20)}`,
        org_id: p.org_id,
        user_id: userId,
        agent_id: body.agent_id,
        role: body.role,
      })
      .onConflictDoUpdate({
        target: [schema.user_agent_roles.user_id, schema.user_agent_roles.agent_id],
        set: { role: body.role },
      })
      .returning();

    return c.json(assignment, 201);
  },
);

// ── DELETE /v1/admin/users/:id/agent-roles/:agentId — remove assignment ────
users.delete("/v1/admin/users/:id/agent-roles/:agentId", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const userId = c.req.param("id");
  const agentId = c.req.param("agentId");
  await db
    .delete(schema.user_agent_roles)
    .where(
      and(
        eq(schema.user_agent_roles.user_id, userId),
        eq(schema.user_agent_roles.agent_id, agentId),
        eq(schema.user_agent_roles.org_id, p.org_id),
      ),
    );
  return c.json({ deleted: true });
});

// ── DELETE /v1/admin/users/:id — deactivate (owner only) ───────────────────
users.delete("/v1/admin/users/:id", requireAuth(), requireRole("owner"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  if (id === p.id) throw Errors.forbidden("You cannot delete your own account");

  const [deleted] = await db
    .delete(schema.users)
    .where(and(eq(schema.users.id, id), eq(schema.users.org_id, p.org_id)))
    .returning({ id: schema.users.id });
  if (!deleted) throw Errors.notFound("User not found");

  // Also revoke their sessions
  await db.delete(schema.sessions).where(eq(schema.sessions.userId, id)).catch(() => {});
  await auditFromPrincipal(p, "user.delete", "user", id);
  return c.json({ deleted: true, id });
});

// re-export for route file wiring
export { canManageAgent };
