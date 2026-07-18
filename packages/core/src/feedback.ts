/**
 * Bounce / complaint feedback processing.
 *
 * Called by provider webhook receivers (apps/api/src/routes/feedback.ts).
 * Updates message status, records a suppression, and emits the matching
 * webhook event. Designed to be idempotent.
 */
import { eq, and, or, sql } from "drizzle-orm";
import { getDb, schema } from "@myronai/db";
import { recordSuppression, type SuppressionReason } from "./suppressions.js";

export interface FeedbackEvent {
  org_id: string;
  recipient_email: string;
  reason: SuppressionReason;
  /** Which provider reported this (ses, resend, ...). */
  provider?: string | null;
  /** The provider's id for the original outbound message, if known. */
  provider_message_id?: string | null;
  /** "permanent" / "transient" — provider-specific. */
  bounce_type?: string | null;
  /** SMTP reply text / diagnostic. */
  diagnostic_code?: string | null;
  /** The MyronAI message_id, if discoverable. */
  message_id?: string | null;
}

/**
 * Pure attribution match: given candidate outbound rows and a provider id,
 * pick the row whose provider_message_id or headers x-myronai-provider-id match.
 * Exported for unit tests (two-org attribution without Postgres).
 */
export function matchOutboundByProviderId(
  candidates: {
    id: string;
    org_id: string;
    inbox_id: string;
    provider_message_id?: string | null;
    headers?: Record<string, string> | null;
  }[],
  providerMessageId: string,
): { id: string; org_id: string; inbox_id: string } | null {
  for (const c of candidates) {
    if (c.provider_message_id && c.provider_message_id === providerMessageId) {
      return { id: c.id, org_id: c.org_id, inbox_id: c.inbox_id };
    }
    if (c.headers?.["x-myronai-provider-id"] === providerMessageId) {
      return { id: c.id, org_id: c.org_id, inbox_id: c.inbox_id };
    }
  }
  return null;
}

/**
 * Look up an outbound message by provider id across orgs (for attribution).
 * Returns the matching message id + org_id, or null.
 */
export async function findOutboundByProviderId(
  providerMessageId: string,
): Promise<{ id: string; org_id: string; inbox_id: string } | null> {
  const db = getDb();
  const byColumn = await db
    .select({
      id: schema.messages.id,
      org_id: schema.messages.org_id,
      inbox_id: schema.messages.inbox_id,
      provider_message_id: schema.messages.provider_message_id,
      headers: schema.messages.headers,
    })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.direction, "outbound"),
        eq(schema.messages.provider_message_id, providerMessageId),
      ),
    )
    .limit(5);
  const colHit = matchOutboundByProviderId(byColumn, providerMessageId);
  if (colHit) return colHit;

  // Fallback: headers->>'x-myronai-provider-id' for rows written before the column.
  const byHeader = await db
    .select({
      id: schema.messages.id,
      org_id: schema.messages.org_id,
      inbox_id: schema.messages.inbox_id,
      provider_message_id: schema.messages.provider_message_id,
      headers: schema.messages.headers,
    })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.direction, "outbound"),
        sql`${schema.messages.headers}->>'x-myronai-provider-id' = ${providerMessageId}`,
      ),
    )
    .limit(5);
  return matchOutboundByProviderId(byHeader, providerMessageId);
}

/**
 * Process a single bounce/complaint event.
 * 1. Attribute to outbound message via provider_message_id when possible.
 * 2. Record the suppression (idempotent) under the resolved org.
 * 3. Mark message status bounced/complained.
 * 4. Return the resolved message id (for webhook emission by the caller).
 */
export async function processFeedback(ev: FeedbackEvent): Promise<{ message_id: string | null; org_id: string }> {
  const db = getDb();
  let messageId = ev.message_id ?? null;
  let orgId = ev.org_id;

  // Prefer provider id attribution — resolves the correct org in multi-tenant deploys.
  if (!messageId && ev.provider_message_id) {
    const found = await findOutboundByProviderId(ev.provider_message_id);
    if (found) {
      messageId = found.id;
      orgId = found.org_id;
    } else {
      // Scoped fallback within the caller-provided org (legacy message_id_header match).
      const candidates = await db
        .select({ id: schema.messages.id })
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.org_id, orgId),
            eq(schema.messages.direction, "outbound"),
            or(
              eq(schema.messages.provider_message_id, ev.provider_message_id),
              eq(schema.messages.message_id_header, ev.provider_message_id),
              sql`${schema.messages.headers}->>'x-myronai-provider-id' = ${ev.provider_message_id}`,
            ),
          ),
        )
        .limit(5);
      if (candidates[0]) messageId = candidates[0].id;
    }
  }

  await recordSuppression({
    org_id: orgId,
    recipient_email: ev.recipient_email,
    reason: ev.reason,
    provider: ev.provider,
    provider_message_id: ev.provider_message_id,
    bounce_type: ev.bounce_type,
    diagnostic_code: ev.diagnostic_code,
  });

  if (messageId) {
    const newStatus = ev.reason === "complaint" ? "complained" : "bounced";
    await db
      .update(schema.messages)
      .set({ status: newStatus })
      .where(eq(schema.messages.id, messageId));
  }

  return { message_id: messageId, org_id: orgId };
}
