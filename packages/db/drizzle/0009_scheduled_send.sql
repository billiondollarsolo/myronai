-- Migration 0009: scheduled send.
-- Drafts can carry a future send_at; the housekeeping sweep dispatches them.
ALTER TABLE "drafts" ADD COLUMN IF NOT EXISTS "send_at" timestamptz;
ALTER TABLE "drafts" ADD COLUMN IF NOT EXISTS "send_status" text;
CREATE INDEX IF NOT EXISTS "idx_drafts_scheduled"
  ON "drafts"("send_status", "send_at")
  WHERE "send_status" = 'scheduled';
