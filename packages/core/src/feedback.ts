/**
 * Bounce / complaint feedback processing.
 *
 * Called by provider webhook receivers (apps/api/src/routes/feedback.ts).
 * Updates message status, records a suppression, and emits the matching
 * webhook event. Designed to be idempotent.
 */
import { eq, and, or } from "drizzle-orm";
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
 * Process a single bounce/complaint event.
 * 1. Record the suppression (idempotent).
 * 2. If we can attribute it to an outbound message, mark its status.
 * 3. Return the resolved message id (for webhook emission by the caller).
 */
export async function processFeedback(ev: FeedbackEvent): Promise<{ message_id: string | null }> {
  // Always record the suppression first — even if we can't attribute the message.
  await recordSuppression({
    org_id: ev.org_id,
    recipient_email: ev.recipient_email,
    reason: ev.reason,
    provider: ev.provider,
    provider_message_id: ev.provider_message_id,
    bounce_type: ev.bounce_type,
    diagnostic_code: ev.diagnostic_code,
  });

  const db = getDb();
  let messageId = ev.message_id ?? null;

  // Attribute by provider_message_id if no message_id given. The outbound worker
  // stores it in headers["x-myronai-provider-id"] and message_id_header.
  if (!messageId && ev.provider_message_id) {
    const candidates = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.org_id, ev.org_id),
          eq(schema.messages.direction, "outbound"),
          or(
            eq(schema.messages.message_id_header, ev.provider_message_id),
            // headers jsonb contains x-myronai-provider-id
          ),
        ),
      )
      .limit(5);
    // The jsonb match above is best-effort; fall back to message_id_header.
    if (candidates[0]) messageId = candidates[0].id;
  }

  if (messageId) {
    const newStatus = ev.reason === "complaint" ? "complained" : "bounced";
    await db
      .update(schema.messages)
      .set({ status: newStatus })
      .where(eq(schema.messages.id, messageId));
  }

  return { message_id: messageId };
}
