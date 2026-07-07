-- Migration 0015: attachment text extraction for search (borrow #4).
-- Nullable text column holding extracted plaintext from SAFE attachment types
-- (text/plain, application/json, text/csv, text/markdown) under a size cap.
-- Binary/unknown/oversized attachments leave this null. Additive & nullable.
ALTER TABLE "attachments" ADD COLUMN IF NOT EXISTS "search_text" text;
