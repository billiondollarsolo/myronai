import type { Context, MiddlewareHandler } from "hono";
import { eq, and, isNull, inArray } from "drizzle-orm";
import { ApiError, Errors } from "./errors.js";
import { hashString } from "@myronai/config";
import {
  type Scope,
  type GlobalRole,
  type AgentRole,
  type AgentAssignment,
  HUMAN_SCOPES,
  hasScope,
  resolveScopes,
  type RolePreset,
} from "@myronai/contracts";
import { db, schema } from "@myronai/db";
import { recordAudit, recordEvent } from "@myronai/core";

/** Authenticated principal — either a human session or an API key. */
export interface AuthPrincipal {
  type: "user" | "api_key";
  id: string;
  org_id: string;
  scopes: Scope[];
  /** inbox ids the principal may touch; null means all inboxes in the org. */
  inbox_ids: string[] | null;
  /** pod (tenant) this principal is scoped to; null = org-level (all pods). */
  pod_id?: string | null;
  agent_id?: string | null;
  // ── human-only ──
  user_role?: GlobalRole;
  /** per-agent assignments for members; empty for admins (who manage all). */
  agent_roles?: AgentAssignment[];
}

type Vars = { principal: AuthPrincipal };

/**
 * Resolve the principal from either a Bearer API key or a session cookie.
 * Sets c.var.principal. Does not require auth — routes gate explicitly.
 */
export const authMiddleware: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
  // The Cloudflare inbound adapter authenticates with its own shared token
  // (CLOUDFLARE_INBOUND_TOKEN, not an API key), sent as `Authorization: Bearer
  // <token>`. Bypass here so it isn't 401'd by resolveApiKey before the route's
  // own checkToken runs. The route fails closed on its own.
  if (c.req.path === "/internal/inbound/cloudflare") return next();

  const auth = c.req.header("authorization") ?? "";
  const cookie = c.req.header("cookie") ?? "";

  // 1. Bearer API key
  const bearerMatch = auth.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch) {
    const key = bearerMatch[1]!.trim();
    const principal = await resolveApiKey(key);
    if (principal) {
      // ── IP allow-list enforcement ──
      const ipAllowList = await getKeyField(principal.id, "ip_allow_list");
      if (ipAllowList && Array.isArray(ipAllowList) && ipAllowList.length > 0) {
        const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "127.0.0.1";
        if (!ipAllowList.includes(clientIp)) {
          // Always-on audit (recordEvent is org opt-in and may be off).
          void recordAudit({
            org_id: principal.org_id,
            actor_type: "api_key",
            actor_id: principal.id,
            action: "auth.ip_blocked",
            target_type: "endpoint",
            target_id: c.req.path,
            ip: clientIp,
            metadata: { method: c.req.method },
          }).catch(() => {});
          throw Errors.forbidden(`IP ${clientIp} not in allow-list for this API key`);
        }
      }

      // ── Rate limiting (fixed minute window via Valkey) ──
      const rateLimit = await getKeyField(principal.id, "rate_limit_per_minute");
      if (rateLimit && typeof rateLimit === "number" && rateLimit > 0) {
        const { allowed, retryAfterSeconds } = await checkRateLimit(principal.id, rateLimit);
        if (!allowed) {
          void recordAudit({
            org_id: principal.org_id,
            actor_type: "api_key",
            actor_id: principal.id,
            action: "auth.rate_limited",
            target_type: "endpoint",
            target_id: c.req.path,
            ip: c.req.header("x-forwarded-for") ?? undefined,
            metadata: { method: c.req.method, limit: rateLimit },
          }).catch(() => {});
          throw Errors.rateLimited(`Rate limit exceeded (${rateLimit}/min) for this API key`, {
            retryAfter: retryAfterSeconds,
          });
        }
      }

      c.set("principal", principal);
      // High-volume API access log (opt-in)
      recordEvent({
        org_id: principal.org_id,
        category: "api_access",
        event_type: "api.key_used",
        actor_type: "api_key",
        actor_id: principal.id,
        target_type: "endpoint",
        target_id: c.req.path,
        ip: c.req.header("x-forwarded-for") ?? undefined,
        user_agent: c.req.header("user-agent") ?? undefined,
        metadata: { method: c.req.method },
      }).catch(() => {});
      return next();
    }
    // Bad key: always-on audit_log. Use a real org FK when the default org
    // exists; otherwise skip the write (org_id is NOT NULL FK → silent fail).
    void (async () => {
      try {
        const defaultOrg = process.env.DEFAULT_ORG_ID ?? "org_default";
        const orgRow = await db
          .select({ id: schema.orgs.id })
          .from(schema.orgs)
          .where(eq(schema.orgs.id, defaultOrg))
          .limit(1);
        if (!orgRow[0]) {
          // Fall back to any seeded org so the FK still succeeds.
          const any = await db.select({ id: schema.orgs.id }).from(schema.orgs).limit(1);
          if (!any[0]) return; // no orgs yet — skip rather than FK-fail
          await recordAudit({
            org_id: any[0].id,
            actor_type: "system",
            actor_id: key.startsWith("myronai_") ? key.slice(0, 16) : "invalid",
            action: "auth.key_rejected",
            target_type: "endpoint",
            target_id: c.req.path,
            ip: c.req.header("x-forwarded-for") ?? undefined,
            metadata: { method: c.req.method },
          });
          return;
        }
        await recordAudit({
          org_id: defaultOrg,
          actor_type: "system",
          actor_id: key.startsWith("myronai_") ? key.slice(0, 16) : "invalid",
          action: "auth.key_rejected",
          target_type: "endpoint",
          target_id: c.req.path,
          ip: c.req.header("x-forwarded-for") ?? undefined,
          metadata: { method: c.req.method },
        });
      } catch {
        /* never block auth on audit */
      }
    })();
    throw Errors.unauthorized("Invalid API key");
  }

  // 2. Session cookie (human) — better-auth validates the full cookie jar
  if (cookie) {
    const principal = await resolveSession(cookie);
    if (principal) {
      c.set("principal", principal);
      return next();
    }
  }

  return next();
};

async function resolveApiKey(rawKey: string): Promise<AuthPrincipal | null> {
  if (!rawKey.startsWith("myronai_")) return null;
  const keyHash = hashString(rawKey);
  const rows = await db
    .select()
    .from(schema.api_keys)
    .where(and(eq(schema.api_keys.key_hash, keyHash), isNull(schema.api_keys.revoked_at)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.expires_at && row.expires_at < new Date()) return null;

  // Touch last_used_at (fire and forget)
  db.update(schema.api_keys)
    .set({ last_used_at: new Date() })
    .where(eq(schema.api_keys.id, row.id))
    .execute()
    .catch(() => {});

  // Expand role preset → concrete scopes
  const scopes = row.role
    ? resolveScopes([...row.scopes, row.role] as (Scope | RolePreset)[])
    : (row.scopes as Scope[]);

  return {
    type: "api_key",
    id: row.id,
    org_id: row.org_id,
    scopes,
    inbox_ids: row.inbox_ids ?? null,
    pod_id: row.pod_id ?? null,
    agent_id: row.agent_id,
  };
}

/**
 * Compute the inbox ids a human member may see.
 * Returns null for admin/owner (unrestricted within the org).
 * Shared by HTTP resolveSession and the WebSocket stream plane.
 */
export async function computeVisibleInboxIds(
  orgId: string,
  userId: string,
  role: GlobalRole,
): Promise<string[] | null> {
  if (role === "admin" || role === "owner") return null;

  const assignments = await db
    .select()
    .from(schema.user_agent_roles)
    .where(eq(schema.user_agent_roles.user_id, userId));
  const agentIds = assignments.map((a) => a.agent_id);

  const personalInboxes = await db
    .select({ id: schema.inboxes.id })
    .from(schema.inboxes)
    .where(
      and(
        eq(schema.inboxes.org_id, orgId),
        eq(schema.inboxes.user_id, userId),
        eq(schema.inboxes.type, "personal"),
      ),
    );

  const inboxSet = new Set<string>(personalInboxes.map((i) => i.id));

  if (agentIds.length > 0) {
    const agentInboxes = await db
      .select({ id: schema.inboxes.id })
      .from(schema.inboxes)
      .where(and(eq(schema.inboxes.org_id, orgId), inArray(schema.inboxes.agent_id, agentIds)));
    agentInboxes.forEach((i) => inboxSet.add(i.id));
  }

  const groupMemberships = await db
    .select({ group_id: schema.mail_group_members.group_id })
    .from(schema.mail_group_members)
    .where(eq(schema.mail_group_members.user_id, userId));
  const groupIds = groupMemberships.map((g) => g.group_id);
  if (groupIds.length > 0) {
    const groupInboxes = await db
      .select({ mailbox_id: schema.mail_groups.mailbox_id })
      .from(schema.mail_groups)
      .where(inArray(schema.mail_groups.id, groupIds));
    groupInboxes.forEach((g) => inboxSet.add(g.mailbox_id));
  }

  const catchAllInboxes = await db
    .select({ id: schema.inboxes.id })
    .from(schema.inboxes)
    .where(and(eq(schema.inboxes.org_id, orgId), eq(schema.inboxes.is_catch_all, true)));
  catchAllInboxes.forEach((i) => inboxSet.add(i.id));

  return [...inboxSet];
}

async function resolveSession(cookieHeader: string): Promise<AuthPrincipal | null> {
  try {
    // Parse the better-auth session token from the cookie header directly.
    // We look up the session by token in our sessions table, which is more
    // reliable than better-auth's getSession (which has cookie-jar quirks with
    // URL-encoded values when called programmatically outside its handler).
    const tokenMatch = cookieHeader.match(/better-auth\.session_token=([^;]+)/);
    if (!tokenMatch) return null;
    const token = decodeURIComponent(tokenMatch[1]!.split(".")[0]!); // token is the part before the dot

    const sessionRows = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.token, token))
      .limit(1);
    const session = sessionRows[0];
    if (!session) return null;
    if (new Date(session.expiresAt) < new Date()) return null;

    // Look up the user
    const userRows = await db.select().from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
    const user = userRows[0];
    if (!user) return null;

    const orgId = user.org_id ?? process.env.DEFAULT_ORG_ID ?? "org_default";
    const role = (user.role ?? "member") as GlobalRole;

    const assignments = await db
      .select()
      .from(schema.user_agent_roles)
      .where(eq(schema.user_agent_roles.user_id, user.id));
    const agent_roles: AgentAssignment[] = assignments.map((a) => ({
      agent_id: a.agent_id,
      role: a.role as AgentRole,
    }));

    const inbox_ids = await computeVisibleInboxIds(orgId, user.id, role);

    return {
      type: "user",
      id: user.id,
      org_id: orgId,
      scopes: HUMAN_SCOPES,
      inbox_ids,
      user_role: role,
      agent_roles: role === "admin" || role === "owner" ? [] : agent_roles,
    };
  } catch (e) {
    console.error("[auth] resolveSession error:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Require an authenticated principal of any kind. */
export function requireAuth(): MiddlewareHandler<{ Variables: Vars }> {
  return async (c, next) => {
    const p = c.get("principal");
    if (!p) throw Errors.unauthorized();
    await next();
  };
}

/** Require a specific scope. Humans (sessions) always pass. */
export function requireScope(scope: Scope): MiddlewareHandler<{ Variables: Vars }> {
  return async (c, next) => {
    const p = c.get("principal");
    if (!p) throw Errors.unauthorized();
    if (p.type === "user") return next(); // humans authorized by role, not scope
    if (!hasScope(p.scopes, scope)) {
      throw Errors.forbidden(`Missing required scope: ${scope}`);
    }
    await next();
  };
}

/** Require a human user session (no API keys). */
export function requireHuman(): MiddlewareHandler<{ Variables: Vars }> {
  return async (c, next) => {
    const p = c.get("principal");
    if (!p) throw Errors.unauthorized();
    if (p.type !== "user") throw Errors.forbidden("This action requires a human session");
    await next();
  };
}

/**
 * Require one of the given global roles (owner/admin). Middleware form.
 * Always use this instead of the dead requireAdmin stub.
 */
export function requireRole(...roles: GlobalRole[]): MiddlewareHandler<{ Variables: Vars }> {
  return async (c, next) => {
    const p = c.get("principal");
    if (!p) throw Errors.unauthorized();
    if (p.type !== "user") throw Errors.forbidden("Admin access required");
    if (!p.user_role || !roles.includes(p.user_role)) {
      throw Errors.forbidden(`Requires one of: ${roles.join(", ")}`);
    }
    await next();
  };
}

/**
 * Verify the principal may touch the given inbox. Works for both API keys
 * (inbox_ids restriction) and humans (computed inbox_ids from memberships).
 */
export async function checkInboxAccess(
  principal: AuthPrincipal,
  inboxOrgId: string,
  inboxId: string,
): Promise<void> {
  if (principal.org_id !== inboxOrgId) {
    throw Errors.forbidden("Inbox belongs to a different organization");
  }
  // Pod (tenant) isolation: a pod-scoped principal may only touch inboxes in its
  // pod. Checked BEFORE the inbox_ids early-return, since a pod key is otherwise
  // unrestricted (inbox_ids null) within its own pod.
  if (principal.pod_id != null) {
    const rows = await db
      .select({ pod_id: schema.inboxes.pod_id })
      .from(schema.inboxes)
      .where(eq(schema.inboxes.id, inboxId))
      .limit(1);
    if (!rows[0] || rows[0].pod_id !== principal.pod_id) {
      throw Errors.forbidden("Inbox belongs to a different pod");
    }
  }
  // inbox_ids null = unrestricted (admins, or keys without a restriction)
  if (principal.inbox_ids === null) return;
  if (!principal.inbox_ids.includes(inboxId)) {
    throw Errors.forbidden("You don't have access to this inbox");
  }
}

/** Inbox ids belonging to a pod (for pod-scoped list/search constraints). */
export async function podInboxIds(orgId: string, podId: string): Promise<string[]> {
  const rows = await db
    .select({ id: schema.inboxes.id })
    .from(schema.inboxes)
    .where(and(eq(schema.inboxes.org_id, orgId), eq(schema.inboxes.pod_id, podId)));
  return rows.map((r) => r.id);
}

/**
 * Resolve the effective inbox-id constraint for read/list/search: intersect the
 * principal's inbox_ids with its pod (if pod-scoped). Returns null only when the
 * principal is unrestricted AND not pod-scoped (i.e. org-level, all inboxes).
 */
export async function effectiveInboxIds(p: AuthPrincipal): Promise<string[] | null> {
  if (p.pod_id == null) return p.inbox_ids;
  const podIds = await podInboxIds(p.org_id, p.pod_id);
  if (p.inbox_ids === null) return podIds;
  return p.inbox_ids.filter((id) => podIds.includes(id));
}

// ── Role/permission helpers (imperative, for use inside handlers) ──────────

/** True if the principal is a global owner or admin. */
export function isOrgAdmin(p: AuthPrincipal | undefined): boolean {
  return !!p && p.type === "user" && (p.user_role === "owner" || p.user_role === "admin");
}

/** True if the principal may manage a given agent (global admin OR agent_admin). */
export function canManageAgent(p: AuthPrincipal, agentId: string): boolean {
  if (p.type !== "user") return false;
  if (p.user_role === "owner" || p.user_role === "admin") return true;
  return p.agent_roles?.some((a) => a.agent_id === agentId && a.role === "agent_admin") ?? false;
}

/** True if the principal may approve actions for a given agent. */
export function canApproveFor(p: AuthPrincipal, agentId: string | null): boolean {
  if (p.type !== "user") return false;
  if (p.user_role === "owner" || p.user_role === "admin") return true;
  if (!agentId) return false;
  return (
    p.agent_roles?.some(
      (a) => a.agent_id === agentId && (a.role === "agent_admin" || a.role === "approver"),
    ) ?? false
  );
}

/** Assert the principal holds one of the given global roles. */
export function assertRole(c: Context, ...roles: GlobalRole[]): void {
  const p = c.get("principal") as AuthPrincipal | undefined;
  if (!p || p.type !== "user") throw Errors.forbidden("Human session required");
  if (!p.user_role || !roles.includes(p.user_role)) {
    throw Errors.forbidden(`Requires one of: ${roles.join(", ")}`);
  }
}

/** @deprecated Use assertRole(c, "owner", "admin") instead. */
export function assertAdmin(c: Context): void {
  assertRole(c, "owner", "admin");
}

// Retained for backward compatibility with existing call sites.
void inArray;

// ── Rate limiting + IP allow-list helpers ──────────────────────────────────

/** Cache of key fields to avoid re-querying on every request. */
const keyFieldCache = new Map<string, { fields: Record<string, unknown>; at: number }>();
const KEY_FIELD_TTL = 10_000; // 10s cache

/** Fetch a specific field from the api_keys row without re-resolving the key. */
async function getKeyField(keyId: string, field: string): Promise<unknown> {
  const cached = keyFieldCache.get(keyId);
  if (cached && Date.now() - cached.at < KEY_FIELD_TTL) {
    return cached.fields[field];
  }
  const rows = await db
    .select({
      rate_limit_per_minute: schema.api_keys.rate_limit_per_minute,
      ip_allow_list: schema.api_keys.ip_allow_list,
    })
    .from(schema.api_keys)
    .where(eq(schema.api_keys.id, keyId))
    .limit(1);
  const row = rows[0] ?? {};
  keyFieldCache.set(keyId, { fields: row as Record<string, unknown>, at: Date.now() });
  return (row as Record<string, unknown>)[field];
}

/** Pure minute-bucket key + retry-after (exported for unit tests). */
export function rateLimitBucket(keyId: string, nowMs: number = Date.now()): {
  windowKey: string;
  retryAfterSeconds: number;
  minuteBucket: number;
} {
  const minuteBucket = Math.floor(nowMs / 60_000);
  const retryAfterSeconds = Math.max(1, Math.ceil(((minuteBucket + 1) * 60_000 - nowMs) / 1000));
  return { windowKey: `ratelimit:${keyId}:${minuteBucket}`, retryAfterSeconds, minuteBucket };
}

/**
 * Fixed-window rate limiter using Valkey/Redis INCR + EXPIRE.
 * Bucket granularity is one minute so `limitPerMinute` is actually per minute.
 * Returns `{ allowed, retryAfterSeconds }` — retryAfter is seconds until the
 * current minute window ends when limited.
 */
export async function checkRateLimit(
  keyId: string,
  limitPerMinute: number,
  nowMs: number = Date.now(),
  /** Optional injected redis for tests (must implement incr + expire). */
  redis?: { incr(k: string): Promise<number>; expire(k: string, s: number): Promise<unknown> },
): Promise<{ allowed: boolean; retryAfterSeconds: number; count: number }> {
  const { windowKey, retryAfterSeconds } = rateLimitBucket(keyId, nowMs);
  try {
    const client =
      redis ??
      (await import("@myronai/queue")).getRateLimitRedis();
    const count = await client.incr(windowKey);
    if (count === 1) {
      await client.expire(windowKey, 120); // self-clean after the fixed window
    }
    return { allowed: count <= limitPerMinute, retryAfterSeconds, count };
  } catch {
    // If Valkey is down, allow the request (fail-open for availability)
    return { allowed: true, retryAfterSeconds: 0, count: 0 };
  }
}
