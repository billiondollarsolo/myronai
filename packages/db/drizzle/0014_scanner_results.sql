-- Migration 0014: per-scanner results for why-flagged observability (Phase 6).
-- Nullable jsonb array of {scanner,verdict,score,action,labels}; only meaningful
-- entries (a verdict or labels) are persisted so clean mail stays null.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "scanner_results" jsonb;
