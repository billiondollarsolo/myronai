/**
 * Suppression list: recipients we refuse to send to.
 *
 * A recipient is suppressed if there is an active row (expires_at IS NULL or
 * expires_at > now()) with reason hard_bounce / complaint / manual / spam.
 * Soft bounces suppress only until their cooldown expires.
 */
import { and, eq, or, isNull, gt, ne } from "drizzle-orm";
import { getDb, schema } from "@myronai/db";

export type SuppressionReason =
  | "hard_bounce"
  | "soft_bounce"
  | "complaint"
  | "manual"
  | "spam";

/** Reasons that block sending permanently (until manually removed). */
const PERMANENT_REASONS: SuppressionReason[] = ["hard_bounce", "complaint", "manual", "spam"];

/** Reasons that block sending transiently (soft-bounce cooldown). */
const SOFT_REASON: SuppressionReason = "soft_bounce";

export interface SuppressionEntry {
  org_id: string;
  recipient_email: string;
  reason: SuppressionReason;
  provider?: string | null;
  provider_message_id?: string | null;
  bounce_type?: string | null;
  diagnostic_code?: string | null;
  source?: "provider" | "manual" | "import";
  /** null = permanent; a Date = suppress until then. */
  expires_at?: Date | null;
}

/**
 * Is the given recipient currently suppressed for the org?
 * Permanent reasons always suppress; soft bounces suppress until cooldown.
 */
export async function isSuppressed(orgId: string, recipientEmail: string): Promise<{
  suppressed: boolean;
  reason?: SuppressionReason;
  expires_at?: Date | null;
}> {
  const db = getDb();
  const rows = await db
    .select({
      reason: schema.suppressions.reason,
      expires_at: schema.suppressions.expires_at,
    })
    .from(schema.suppressions)
    .where(
      and(
        eq(schema.suppressions.org_id, orgId),
        eq(schema.suppressions.recipient_email, recipientEmail.toLowerCase()),
      ),
    );
  const now = new Date();
  for (const r of rows) {
    if (r.reason === SOFT_REASON) {
      // Suppress only if cooldown not yet elapsed
      if (!r.expires_at || r.expires_at > now) {
        return { suppressed: true, reason: SOFT_REASON as SuppressionReason, expires_at: r.expires_at };
      }
    } else if (PERMANENT_REASONS.includes(r.reason as SuppressionReason)) {
      return { suppressed: true, reason: r.reason as SuppressionReason, expires_at: r.expires_at ?? null };
    }
  }
  return { suppressed: false };
}

/**
 * Record a suppression. Idempotent: if an active permanent suppression already
 * exists for the same (org, recipient, reason), update its diagnostic info
 * rather than creating a duplicate.
 */
export async function recordSuppression(entry: SuppressionEntry): Promise<void> {
  const db = getDb();
  const recipient = entry.recipient_email.toLowerCase();
  const softCooldownMs = Number(process.env.SOFT_BOUNCE_COOLDOWN_MINUTES ?? "1440") * 60_000; // default 24h
  const expiresAt =
    entry.reason === SOFT_REASON
      ? entry.expires_at ?? new Date(Date.now() + softCooldownMs)
      : entry.expires_at ?? null;

  // Upsert: replace any existing active row for (org, recipient, reason).
  const existing = await db
    .select({ id: schema.suppressions.id })
    .from(schema.suppressions)
    .where(
      and(
        eq(schema.suppressions.org_id, entry.org_id),
        eq(schema.suppressions.recipient_email, recipient),
        eq(schema.suppressions.reason, entry.reason),
      ),
    )
    .limit(1);

  if (existing[0]) {
    await db
      .update(schema.suppressions)
      .set({
        provider: entry.provider ?? null,
        provider_message_id: entry.provider_message_id ?? null,
        bounce_type: entry.bounce_type ?? null,
        diagnostic_code: entry.diagnostic_code ?? null,
        expires_at: expiresAt,
        created_at: new Date(),
      })
      .where(eq(schema.suppressions.id, existing[0].id));
    return;
  }

  await db.insert(schema.suppressions).values({
    id: `sup_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
    org_id: entry.org_id,
    recipient_email: recipient,
    reason: entry.reason,
    provider: entry.provider ?? null,
    provider_message_id: entry.provider_message_id ?? null,
    bounce_type: entry.bounce_type ?? null,
    diagnostic_code: entry.diagnostic_code ?? null,
    source: entry.source ?? "provider",
    expires_at: expiresAt,
  });
}

/** Manually remove a suppression (admin "unblock"). */
export async function removeSuppression(orgId: string, recipientEmail: string, reason?: SuppressionReason): Promise<number> {
  const db = getDb();
  const conds = [
    eq(schema.suppressions.org_id, orgId),
    eq(schema.suppressions.recipient_email, recipientEmail.toLowerCase()),
  ];
  if (reason) conds.push(eq(schema.suppressions.reason, reason));
  const deleted = await db.delete(schema.suppressions).where(and(...conds)).returning({ id: schema.suppressions.id });
  return deleted.length;
}

// Silence unused import warning if the optimizer strips the only usage.
void ne;
void gt;
void or;
void isNull;
