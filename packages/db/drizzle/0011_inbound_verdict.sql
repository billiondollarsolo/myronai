-- Migration 0011: inbound verdict (spam/blocked/unauthenticated) + auth results.
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "verdict" text;
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "auth_results" jsonb;
