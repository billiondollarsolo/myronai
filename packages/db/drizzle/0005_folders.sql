-- Migration 0005: Gmail-style folders — starred, archived, trashed on threads.

ALTER TABLE "threads" ADD COLUMN IF NOT EXISTS "starred" boolean DEFAULT false NOT NULL;
ALTER TABLE "threads" ADD COLUMN IF NOT EXISTS "archived" boolean DEFAULT false NOT NULL;
ALTER TABLE "threads" ADD COLUMN IF NOT EXISTS "trashed" boolean DEFAULT false NOT NULL;

CREATE INDEX IF NOT EXISTS idx_threads_starred ON "threads"("inbox_id", "starred") WHERE "starred" = true;
CREATE INDEX IF NOT EXISTS idx_threads_trashed ON "threads"("inbox_id", "trashed") WHERE "trashed" = true;
