import { Hono } from "hono";
import { and, eq, gte, lte, sql, inArray, count } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { effectiveInboxIds, requireAuth, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";

type Vars = { principal: AuthPrincipal };
export const metrics = new Hono<{ Variables: Vars }>();

// GET /v1/metrics/events — time-bucketed event counts.
//   ?event_types=a,b  ?start=ISO  ?end=ISO  ?period=<seconds, 1..86400>
metrics.get("/v1/metrics/events", requireAuth(), requireScope("metrics:read"), async (c) => {
  const p = c.get("principal")!;
  // event_log is not pod-partitioned; don't leak cross-pod event counts.
  if (p.pod_id != null) throw Errors.forbidden("Event metrics are org-level; not available to pod-scoped keys");
  const period = Math.min(Math.max(Number(c.req.query("period") ?? 3600), 1), 86_400);
  const start = c.req.query("start") ? new Date(c.req.query("start")!) : new Date(Date.now() - 7 * 86_400_000);
  const end = c.req.query("end") ? new Date(c.req.query("end")!) : new Date();
  const eventTypes = c.req.query("event_types")?.split(",").map((s) => s.trim()).filter(Boolean);

  const conds = [
    eq(schema.event_log.org_id, p.org_id),
    gte(schema.event_log.created_at, start),
    lte(schema.event_log.created_at, end),
  ];
  if (eventTypes?.length) conds.push(inArray(schema.event_log.event_type, eventTypes));

  const rows = await db
    .select({
      bucket: sql<string>`date_bin(make_interval(secs => ${period}), ${schema.event_log.created_at}, ${start.toISOString()}::timestamptz)`,
      event_type: schema.event_log.event_type,
      count: count(),
    })
    .from(schema.event_log)
    .where(and(...conds))
    .groupBy(sql`1`, schema.event_log.event_type)
    .orderBy(sql`1`);

  return c.json({ period, start: start.toISOString(), end: end.toISOString(), buckets: rows });
});

// GET /v1/metrics/usage — point-in-time usage counters.
//   ?types=message_count,thread_count,inbox_count,storage_bytes
metrics.get("/v1/metrics/usage", requireAuth(), requireScope("metrics:read"), async (c) => {
  const p = c.get("principal")!;
  const requested = c.req.query("types")?.split(",").map((s) => s.trim()) ?? [
    "message_count",
    "thread_count",
    "inbox_count",
    "storage_bytes",
  ];
  const out: Record<string, number> = {};

  // Always apply effectiveInboxIds so pod-scoped AND non-pod restricted keys
  // (inbox_ids allowlist) only see counts for inboxes they can access.
  const scopeIds = await effectiveInboxIds(p);
  const inboxScope =
    scopeIds !== null
      ? inArray(schema.messages.inbox_id, scopeIds.length ? scopeIds : ["__none__"])
      : eq(schema.messages.org_id, p.org_id);
  const threadScope =
    scopeIds !== null
      ? inArray(schema.threads.inbox_id, scopeIds.length ? scopeIds : ["__none__"])
      : eq(schema.threads.org_id, p.org_id);

  if (requested.includes("message_count")) {
    out.message_count = (await db.select({ c: count() }).from(schema.messages).where(inboxScope))[0]?.c ?? 0;
  }
  if (requested.includes("thread_count")) {
    out.thread_count = (await db.select({ c: count() }).from(schema.threads).where(threadScope))[0]?.c ?? 0;
  }
  if (requested.includes("inbox_count")) {
    out.inbox_count =
      scopeIds !== null
        ? scopeIds.length
        : (await db.select({ c: count() }).from(schema.inboxes).where(eq(schema.inboxes.org_id, p.org_id)))[0]?.c ?? 0;
  }
  if (requested.includes("storage_bytes")) {
    const r = await db
      .select({ s: sql<number>`COALESCE(SUM(${schema.attachments.size}), 0)` })
      .from(schema.attachments)
      .innerJoin(schema.messages, eq(schema.attachments.message_id, schema.messages.id))
      .where(inboxScope);
    out.storage_bytes = Number(r[0]?.s ?? 0);
  }
  // Verdict counts (spam/blocked/unauthenticated) reuse the same pod scope.
  for (const v of ["spam", "blocked", "unauthenticated"] as const) {
    if (!requested.includes(`${v}_count`)) continue;
    out[`${v}_count`] =
      (await db.select({ c: count() }).from(schema.messages).where(and(inboxScope, eq(schema.messages.verdict, v))))[0]?.c ??
      0;
  }

  return c.json({ usage: out });
});
