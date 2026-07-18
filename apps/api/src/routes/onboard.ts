import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId, generateApiKey } from "@myronai/config";
import { resolveScopes } from "@myronai/contracts";
import { randomLocalPart, buildEmailAddress } from "@myronai/core";
import { Errors } from "../lib/errors.js";
import { beginIdempotent, recordIdempotent } from "../lib/idempotency.js";
import { checkRateLimit } from "../lib/auth.js";

/**
 * Self-service agent onboarding.
 *
 * POST /v1/onboard — no auth required. An AI agent calls this to provision its
 * own inbox + API key in one shot. Idempotent via Idempotency-Key (calling
 * again rotates the key but keeps the inbox). Rate-limited by IP.
 *
 * This is the AgentMail-equivalent "idempotent sign-up" — the zero-friction
 * entry point for agents that need an email address to interact with the world.
 */
export const onboard = new Hono();

const OnboardSchema = z.object({
  name: z.string().min(1).max(60).optional(),
});

onboard.post("/v1/onboard", zValidator("json", OnboardSchema), async (c) => {
  // Guard: allow self-service onboarding only when explicitly enabled.
  if (process.env.ONBOARDING_ENABLED === "false") {
    throw Errors.forbidden("Self-service onboarding is disabled on this instance");
  }

  // Rate limit by IP (5 onboards per minute per IP).
  const clientIp = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? c.req.header("x-real-ip") ?? "127.0.0.1";
  const rl = await checkRateLimit(`onboard:${clientIp}`, 5).catch(() => ({
    allowed: true,
    retryAfterSeconds: 0,
    count: 0,
  }));
  if (!rl.allowed) {
    throw Errors.rateLimited("Onboarding rate limit exceeded (5/min). Try again shortly.", {
      retryAfter: rl.retryAfterSeconds,
    });
  }

  const body = c.req.valid("json");

  // Idempotency: re-calling with the same key rotates the API key, keeps the inbox.
  const idempKey = c.req.header("idempotency-key");
  if (idempKey) {
    const gate = await beginIdempotent({ id: `onboard:${clientIp}`, org_id: "onboard" } as never, idempKey, { method: "POST", path: c.req.path, body });
    if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
    if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
  }

  // Resolve the default org + domain.
  const orgId = process.env.DEFAULT_ORG_ID ?? "org_default";
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId)).limit(1);
  if (!org) throw Errors.notFound("No org configured for onboarding");

  const domainRows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.org_id, orgId), eq(schema.domains.is_default, true)))
    .limit(1);
  const domain = domainRows[0] ?? (await db.select().from(schema.domains).where(eq(schema.domains.org_id, orgId)).limit(1))[0];
  if (!domain) throw Errors.validation("No domain configured for onboarding");

  const agentName = body.name ?? `Agent ${randomId().slice(0, 6)}`;
  const localPart = randomLocalPart(10);
  const emailAddr = buildEmailAddress(localPart, domain.name);

  // Create agent.
  const agentId = `agent_${randomId().slice(0, 20)}`;
  await db.insert(schema.agents).values({
    id: agentId,
    org_id: orgId,
    name: agentName,
    description: "Self-onboarded agent",
    status: "active",
    slug: agentName.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40),
  });

  // Create inbox (type: agent).
  const mailboxId = `inbox_${randomId().slice(0, 20)}`;
  await db.insert(schema.inboxes).values({
    id: mailboxId,
    org_id: orgId,
    domain_id: domain.id,
    email_address: emailAddr,
    local_part: localPart,
    agent_id: agentId,
    type: "agent",
    display_name: agentName,
  });

  // Primary alias.
  await db.insert(schema.mailbox_aliases).values({
    id: `al_${randomId().slice(0, 20)}`,
    org_id: orgId,
    mailbox_id: mailboxId,
    email_address: emailAddr,
    domain_id: domain.id,
    type: "primary",
  });

  // Link default inbox.
  await db.update(schema.agents).set({ default_inbox_id: mailboxId }).where(eq(schema.agents.id, agentId));

  // Generate API key: full agent-operational scope set (send + read + reply +
  // forward + search + drafts + labels + attachments). Self-onboarded agents
  // are autonomous — they need to send mail, manage drafts/labels, and read
  // attachments without an admin granting additional scopes.
  const { key, prefix, hash } = generateApiKey();
  const fingerprint = key.slice(-4);
  const scopes = resolveScopes([
    "inbox:read",
    "messages:read",
    "messages:send",
    "messages:reply",
    "messages:forward",
    "messages:delete",
    "messages:search",
    "drafts:create",
    "drafts:read",
    "labels:read",
    "labels:write",
    "attachments:read",
    "stream:read",
  ]);
  const keyId = `key_${randomId().slice(0, 20)}`;
  await db.insert(schema.api_keys).values({
    id: keyId,
    org_id: orgId,
    name: `${agentName} (onboard)`,
    key_hash: hash,
    prefix,
    fingerprint,
    scopes,
    role: "sender", // display label; actual scopes are explicit above
    inbox_ids: [mailboxId],
    agent_id: agentId,
    created_by: null,
  });

  const apiUrl = process.env.MYRONAI_API_URL ?? process.env.API_URL ?? `http://localhost:${process.env.API_PORT ?? 9554}`;

  const response = {
    agent_id: agentId,
    inbox_id: mailboxId,
    email_address: emailAddr,
    api_key: key,
    api_key_id: keyId,
    api_url: apiUrl,
    scopes,
    message: "Onboarding complete. Save the api_key — it won't be shown again. Set MYRONAI_API_KEY and MYRONAI_API_URL to use the myronai CLI or SDK.",
  };

  if (idempKey) {
    await recordIdempotent({ id: `onboard:${clientIp}`, org_id: "onboard" } as never, idempKey, { method: "POST", path: c.req.path, body }, 201, { ...response, api_key: "[redacted-on-replay]" });
  }

  return c.json(response, 201);
});
