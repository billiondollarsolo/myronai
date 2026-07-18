-- Migration 0017: inbound ingest dedup + outbound provider message id for feedback.

-- Dedicated provider id for bounce/complaint attribution (nullable, additive).
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "provider_message_id" text;
CREATE INDEX IF NOT EXISTS idx_messages_provider_message_id
  ON "messages" ("org_id", "provider_message_id")
  WHERE "provider_message_id" IS NOT NULL;

-- Dedupe existing inbound rows sharing (inbox_id, message_id_header, direction)
-- before adding the unique index. Keep the oldest row per group.
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY inbox_id, message_id_header, direction
           ORDER BY created_at ASC, id ASC
         ) AS rn
  FROM messages
  WHERE message_id_header IS NOT NULL AND message_id_header <> ''
)
DELETE FROM messages
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- Partial unique index: only when message_id_header is present.
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_ingest_dedup
  ON "messages" ("inbox_id", "message_id_header", "direction")
  WHERE "message_id_header" IS NOT NULL AND "message_id_header" <> '';
