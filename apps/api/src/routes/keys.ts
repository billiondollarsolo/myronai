import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, isNull } from "drizzle-orm";
import { CreateApiKeySchema, PatchApiKeySchema } from "@myronai/contracts";
import { db, schema } from "@myronai/db";
import { generateApiKey, randomId } from "@myronai/config";
import { resolveScopes } from "@myronai/contracts";
import {
  assertAdmin,
  effectiveInboxIds,
  requireAuth,
  requireHuman,
  requireRole,
  requireScope,
  type AuthPrincipal,
} from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { auditFromPrincipal } from "../lib/audit.js";
import { beginIdempotent, recordIdempotent } from "../lib/idempotency.js";

type Vars = { principal: AuthPrincipal };
export const keys = new Hono<{ Variables: Vars }>();

// GET /v1/api_keys
keys.get("/v1/api_keys", requireAuth(), requireScope("keys:manage"), async (c) => {
  const p = c.get("principal")!;
  if (p.type === "api_key") assertAdmin(c); // only humans or admin keys
  const rows = await db
    .select({
      id: schema.api_keys.id,
      org_id: schema.api_keys.org_id,
      name: schema.api_keys.name,
      prefix: schema.api_keys.prefix,
      scopes: schema.api_keys.scopes,
      role: schema.api_keys.role,
      inbox_ids: schema.api_keys.inbox_ids,
      agent_id: schema.api_keys.agent_id,
      expires_at: schema.api_keys.expires_at,
      last_used_at: schema.api_keys.last_used_at,
      created_at: schema.api_keys.created_at,
      rate_limit_per_minute: schema.api_keys.rate_limit_per_minute,
      ip_allow_list: schema.api_keys.ip_allow_list,
    })
    .from(schema.api_keys)
    .where(and(eq(schema.api_keys.org_id, p.org_id), isNull(schema.api_keys.revoked_at)))
    .orderBy(desc(schema.api_keys.created_at));
  return c.json({ items: rows, total: rows.length });
});

// PATCH /v1/api_keys/:id — update mutable fields (not scopes/role — rotate instead)
keys.patch(
  "/v1/api_keys/:id",
  requireAuth(),
  requireHuman(),
  requireRole("owner", "admin"),
  zValidator("json", PatchApiKeySchema),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    const body = c.req.valid("json");
    const [updated] = await db
      .update(schema.api_keys)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.inbox_ids !== undefined ? { inbox_ids: body.inbox_ids } : {}),
        ...(body.agent_id !== undefined ? { agent_id: body.agent_id } : {}),
        ...(body.expires_at !== undefined
          ? { expires_at: body.expires_at ? new Date(body.expires_at) : null }
          : {}),
        ...(body.rate_limit_per_minute !== undefined ? { rate_limit_per_minute: body.rate_limit_per_minute } : {}),
        ...(body.ip_allow_list !== undefined ? { ip_allow_list: body.ip_allow_list } : {}),
      })
      .where(and(eq(schema.api_keys.id, id), eq(schema.api_keys.org_id, p.org_id), isNull(schema.api_keys.revoked_at)))
      .returning();
    if (!updated) throw Errors.notFound("API key not found");
    await auditFromPrincipal(p, "key.update", "api_key", id);
    return c.json({ updated: true, id });
  },
);

// POST /v1/api_keys — returns the secret ONCE
keys.post(
  "/v1/api_keys",
  requireAuth(),
  requireHuman(),
  requireRole("owner", "admin"),
  zValidator("json", CreateApiKeySchema),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");

    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      // Idempotency note: returning a new secret twice is unsafe; block replay.
      const gate = await beginIdempotent(p, idempKey, {
        method: "POST",
        path: c.req.path,
        body,
      });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request body");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    const { key, prefix, hash } = generateApiKey();
    const scopes = resolveScopes([...(body.scopes ?? []), ...(body.role ? [body.role as never] : [])]);

    // Defense in depth: created key scopes must be ⊆ creator's scopes.
    const creatorScopes = new Set(p.scopes);
    for (const s of scopes) {
      if (!creatorScopes.has(s as never)) {
        throw Errors.forbidden(`Cannot grant scope not held by creator: ${s}`);
      }
    }

    // Pod-scoping: if a pod is named, it must belong to this org. The resulting
    // key can only see/create resources in that pod.
    if (body.pod_id) {
      const pod = (await db.select({ id: schema.pods.id }).from(schema.pods).where(and(eq(schema.pods.id, body.pod_id), eq(schema.pods.org_id, p.org_id))).limit(1))[0];
      if (!pod) throw Errors.validation("pod_id does not belong to this organization");
    }

    // inbox_ids must be a subset of the creator's effective reach when restricted.
    if (body.inbox_ids && body.inbox_ids.length > 0) {
      const allowed = await effectiveInboxIds(p);
      if (allowed !== null) {
        const allowedSet = new Set(allowed);
        for (const id of body.inbox_ids) {
          if (!allowedSet.has(id)) {
            throw Errors.forbidden(`inbox_ids includes inbox outside creator reach: ${id}`);
          }
        }
      }
    }

    const id = `key_${randomId().slice(0, 20)}`;
    await db.insert(schema.api_keys).values({
      id,
      org_id: p.org_id,
      pod_id: body.pod_id ?? null,
      name: body.name,
      key_hash: hash,
      prefix,
      scopes,
      role: body.role ?? null,
      inbox_ids: body.inbox_ids ?? null,
      agent_id: body.agent_id ?? null,
      expires_at: body.expires_at ? new Date(body.expires_at) : null,
      rate_limit_per_minute: body.rate_limit_per_minute ?? null,
      ip_allow_list: body.ip_allow_list ?? null,
      created_by: p.id,
    });

    const response = {
      id,
      org_id: p.org_id,
      pod_id: body.pod_id ?? null,
      name: body.name,
      prefix,
      scopes,
      role: body.role ?? null,
      inbox_ids: body.inbox_ids ?? null,
      agent_id: body.agent_id ?? null,
      expires_at: body.expires_at ?? null,
      rate_limit_per_minute: body.rate_limit_per_minute ?? null,
      ip_allow_list: body.ip_allow_list ?? null,
      last_used_at: null,
      created_at: new Date().toISOString(),
      key, // secret returned once
    };
    if (idempKey) {
      await recordIdempotent(
        p,
        idempKey,
        { method: "POST", path: c.req.path, body },
        201,
        { ...response, key: "[redacted-on-replay]" },
      );
    }
    await auditFromPrincipal(p, "key.create", "api_key", id, { name: body.name, role: body.role ?? null });
    return c.json(response, 201);
  },
);

// DELETE /v1/api_keys/:id — revoke
keys.delete("/v1/api_keys/:id", requireAuth(), requireHuman(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const [updated] = await db
    .update(schema.api_keys)
    .set({ revoked_at: new Date() })
    .where(and(eq(schema.api_keys.id, id), eq(schema.api_keys.org_id, p.org_id)))
    .returning();
  if (!updated) throw Errors.notFound("API key not found");
  await auditFromPrincipal(p, "key.revoke", "api_key", id);
  return c.json({ revoked: true, id });
});

// POST /v1/api_keys/:id/rotate — rotate a key with a grace period.
// Creates a new key, marks the old key to auto-revoke after grace_hours (default 24),
// and returns the new key. The old key continues to work until the grace period expires.
const GRACE_HOURS = Number(process.env.KEY_ROTATION_GRACE_HOURS ?? "24");

keys.post("/v1/api_keys/:id/rotate", requireAuth(), requireHuman(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const oldId = c.req.param("id");

  // Verify the old key exists and belongs to this org
  const [oldKey] = await db
    .select()
    .from(schema.api_keys)
    .where(and(eq(schema.api_keys.id, oldId), eq(schema.api_keys.org_id, p.org_id), isNull(schema.api_keys.revoked_at)))
    .limit(1);
  if (!oldKey) throw Errors.notFound("API key not found");

  // Generate the new key
  const { key, prefix, hash } = generateApiKey();
  const fingerprint = key.slice(-4);
  const newId = `key_${randomId().slice(0, 20)}`;
  const graceExpiresAt = new Date(Date.now() + GRACE_HOURS * 3600_000);

  // Create the new key (same scopes/role/inbox_ids/agent_id as the old one)
  await db.insert(schema.api_keys).values({
    id: newId,
    org_id: p.org_id,
    name: `${oldKey.name} (rotated)`,
    key_hash: hash,
    prefix,
    fingerprint,
    scopes: oldKey.scopes,
    role: oldKey.role,
    inbox_ids: oldKey.inbox_ids,
    agent_id: oldKey.agent_id ?? null,
    rate_limit_per_minute: oldKey.rate_limit_per_minute ?? null,
    ip_allow_list: oldKey.ip_allow_list ?? null,
    rotated_from: oldId,
    created_by: p.id,
  });

  // Schedule the old key for auto-revocation after the grace period.
  // We set expires_at to the grace deadline so resolveApiKey rejects it after.
  await db
    .update(schema.api_keys)
    .set({ expires_at: graceExpiresAt })
    .where(eq(schema.api_keys.id, oldId));

  await auditFromPrincipal(p, "key.rotate", "api_key", newId, { rotated_from: oldId, grace_hours: GRACE_HOURS });

  return c.json({
    id: newId,
    key,
    prefix,
    fingerprint,
    scopes: oldKey.scopes,
    role: oldKey.role,
    old_key_id: oldId,
    old_key_expires_at: graceExpiresAt.toISOString(),
    grace_hours: GRACE_HOURS,
  }, 201);
});
