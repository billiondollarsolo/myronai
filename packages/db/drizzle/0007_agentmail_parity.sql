-- Migration 0007: AgentMail parity — inbox metadata + draft state.
-- Adds the 'draft' state to drafts (agent-initiated, non-approval) and a
-- metadata jsonb column to inboxes.

-- Allow 'draft' as a drafts.state value (text enum is enforced in app; the
-- column is already a free text type so no structural change is needed, but
-- we add an index for filtering saved drafts).
CREATE INDEX IF NOT EXISTS "idx_drafts_inbox_state"
  ON "drafts"("inbox_id", "state");

-- Inbox metadata (arbitrary key/value for agent state tracking)
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "metadata" jsonb NOT NULL DEFAULT '{}';
