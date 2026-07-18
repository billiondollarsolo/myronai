-- Migration 0016: GIN index for attachment FTS search_text (parity with idx_messages_fts).
CREATE INDEX IF NOT EXISTS idx_attachments_fts
  ON "attachments" USING gin (to_tsvector('english', coalesce("search_text", '')));
