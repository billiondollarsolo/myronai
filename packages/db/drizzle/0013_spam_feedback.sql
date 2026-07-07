-- Migration 0013: spam_feedback ledger (Phase 6 feedback loop).
-- Append-only human/auto spam|ham labels; feeds embedding-centroid retraining.
CREATE TABLE IF NOT EXISTS "spam_feedback" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "message_id" text,
  "thread_id" text NOT NULL,
  "label" text NOT NULL,
  "source" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

-- Retraining query filters by org and orders by recency.
CREATE INDEX IF NOT EXISTS "idx_spam_feedback_org_label"
  ON "spam_feedback"("org_id", "label", "created_at" DESC);
-- Idempotency check: latest feedback for a thread.
CREATE INDEX IF NOT EXISTS "idx_spam_feedback_org_thread"
  ON "spam_feedback"("org_id", "thread_id", "created_at" DESC);
