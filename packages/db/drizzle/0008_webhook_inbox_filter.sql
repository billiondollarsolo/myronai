-- Migration 0008: webhook inbox filtering.
-- Optional per-webhook inbox allow-list. NULL/empty = deliver all org events.
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "inbox_ids" text[];
