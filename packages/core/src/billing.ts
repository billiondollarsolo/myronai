import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "@myronai/db";

/**
 * Quota + usage tracking for multi-tenant metering.
 *
 * Limits live in the `plans` table (one row per org). Usage is recorded as
 * append-only `usage_events` rows and aggregated per metric per month. When no
 * plan exists (single-org self-host default), all checks pass (unlimited).
 *
 * Metrics:
 *   - inbox_created      → count of inboxes created this period
 *   - message_sent       → outbound messages
 *   - message_received   → inbound messages
 *   - storage_mb         → current storage usage
 *   - webhook_delivered  → webhook deliveries
 */

export type QuotaMetric =
  | "inbox_created"
  | "message_sent"
  | "message_received"
  | "storage_mb"
  | "webhook_delivered";

export interface QuotaCheck {
  allowed: boolean;
  metric: QuotaMetric;
  used: number;
  limit: number | null; // null = unlimited
  /** percent of limit used (0 if unlimited) */
  pct: number;
}

/** Get the effective plan for an org, or null (unlimited) if none. */
export async function getPlan(org_id: string) {
  const rows = await db
    .select()
    .from(schema.plans)
    .where(and(eq(schema.plans.org_id, org_id), eq(schema.plans.status, "active")))
    .limit(1);
  return rows[0] ?? null;
}

/** Record a usage event (fire-and-forget safe). */
export async function recordUsage(
  org_id: string,
  metric: QuotaMetric,
  count = 1,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  const period = new Date().toISOString().slice(0, 7); // YYYY-MM
  await db.insert(schema.usage_events).values({
    id: `use_${org_id}_${metric}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    org_id,
    metric,
    count,
    metadata,
    period,
  });
}

/** Sum usage for a metric in the current period for an org. */
export async function getUsage(org_id: string, metric: QuotaMetric): Promise<number> {
  const period = new Date().toISOString().slice(0, 7);
  const rows = await db
    .select({ total: sql<number>`coalesce(sum(${schema.usage_events.count}), 0)::int` })
    .from(schema.usage_events)
    .where(
      and(
        eq(schema.usage_events.org_id, org_id),
        eq(schema.usage_events.metric, metric),
        eq(schema.usage_events.period, period),
      ),
    );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Check whether an org may perform an action against its plan limits.
 * Returns `{ allowed: true }` when no plan exists (self-host unlimited).
 */
export async function checkQuota(org_id: string, metric: QuotaMetric): Promise<QuotaCheck> {
  const plan = await getPlan(org_id);
  const limitField =
    metric === "inbox_created"
      ? plan?.monthly_inboxes_limit
      : metric === "message_sent" || metric === "message_received"
        ? plan?.monthly_messages_limit
        : metric === "storage_mb"
          ? plan?.monthly_storage_mb
          : null;

  // No plan or no limit set → unlimited
  if (!plan || limitField === null || limitField === undefined) {
    return { allowed: true, metric, used: 0, limit: null, pct: 0 };
  }

  const used = await getUsage(org_id, metric);
  const allowed = used < limitField;
  return {
    allowed,
    metric,
    used,
    limit: limitField,
    pct: limitField > 0 ? Math.round((used / limitField) * 100) : 0,
  };
}

/** Assert a quota is not exceeded; throws a 429-style error if it is. */
export async function assertQuota(org_id: string, metric: QuotaMetric): Promise<void> {
  const check = await checkQuota(org_id, metric);
  if (!check.allowed) {
    throw new QuotaExceededError(metric, check.used, check.limit ?? 0);
  }
}

export class QuotaExceededError extends Error {
  constructor(
    public readonly metric: QuotaMetric,
    public readonly used: number,
    public readonly limit: number,
  ) {
    super(`Quota exceeded for ${metric}: ${used}/${limit}`);
    this.name = "QuotaExceededError";
  }
}

/** Get a full usage summary for an org (for the dashboard). */
export async function getUsageSummary(org_id: string) {
  const plan = await getPlan(org_id);
  const period = new Date().toISOString().slice(0, 7);

  const metrics: QuotaMetric[] = [
    "inbox_created",
    "message_sent",
    "message_received",
    "webhook_delivered",
  ];

  const summary = await Promise.all(
    metrics.map(async (m) => {
      const rows = await db
        .select({ total: sql<number>`coalesce(sum(${schema.usage_events.count}), 0)::int` })
        .from(schema.usage_events)
        .where(
          and(
            eq(schema.usage_events.org_id, org_id),
            eq(schema.usage_events.metric, m),
            gte(schema.usage_events.created_at, sql`date_trunc('month', now())`),
          ),
        );
      const used = Number(rows[0]?.total ?? 0);
      const limit =
        m === "inbox_created"
          ? plan?.monthly_inboxes_limit ?? null
          : m === "message_sent" || m === "message_received"
            ? plan?.monthly_messages_limit ?? null
            : null;
      return { metric: m, used, limit, pct: limit ? Math.round((used / limit) * 100) : 0 };
    }),
  );

  return { plan, period, metrics: summary };
}
