import { pgTable, text, timestamp } from "./_helpers.js";
import { orgs } from "./org.js";

// ── spam_feedback: human (and future auto) spam/ham labels for retraining ──
// Append-only ledger written when a human marks a thread spam / not-spam (the
// bulk spam/unspam UI flows through add_labels/remove_labels on the thread
// update path). label='spam' when the "spam" label is ADDED; label='ham' when
// it's REMOVED (marked not-spam). The embedding scanner (Phase 4) unions this
// with verdict/label signals to retrain per-org centroids.
export const spam_feedback = pgTable("spam_feedback", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  // The specific message this feedback is about, when known. NULL when the
  // signal is thread-level only (the bulk label UI operates on threads).
  message_id: text("message_id"),
  thread_id: text("thread_id").notNull(),
  label: text("label", { enum: ["spam", "ham"] }).notNull(),
  source: text("source", { enum: ["human", "auto"] }).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type SpamFeedbackRow = typeof spam_feedback.$inferSelect;
export type NewSpamFeedback = typeof spam_feedback.$inferInsert;
