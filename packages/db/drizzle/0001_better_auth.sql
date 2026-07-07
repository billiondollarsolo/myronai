-- Migration 0001: DNS verification columns, billing/quotas, semantic search.
-- (The better-auth auth tables — user, session, account, verification,
--  two_factor — are created directly in 0000_initial.sql with their final
--  names, so this migration only adds the post-auth feature tables.)

-- ── DNS verification tracking ──────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'domains') THEN
    ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "last_checked_at" timestamptz;
    ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "dns_records" jsonb DEFAULT '{}'::jsonb;
  END IF;
END $$;

-- ── billing & quotas ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "plans" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "stripe_customer_id" text,
  "stripe_subscription_id" text,
  "status" text DEFAULT 'active' NOT NULL,
  "monthly_inboxes_limit" integer,
  "monthly_messages_limit" integer,
  "monthly_storage_mb" integer,
  "current_period_start" timestamptz,
  "current_period_end" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "usage_events" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "metric" text NOT NULL,
  "count" integer DEFAULT 1 NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "period" text NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_org_period ON "usage_events"("org_id", "period", "metric");

-- ── pgvector for semantic search ───────────────────────────────────────────
-- Requires the pgvector extension (included in the pgvector/pgvector image).
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS "message_embeddings" (
  "id" text PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL REFERENCES "messages"("id") ON DELETE cascade,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "chunk_index" integer DEFAULT 0 NOT NULL,
  "content" text NOT NULL,
  "embedding" vector(1536),
  "model" text DEFAULT 'text-embedding-3-small' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_embeddings_org ON "message_embeddings"("org_id");
CREATE INDEX IF NOT EXISTS idx_embeddings_message ON "message_embeddings"("message_id");
-- ivfflat index for fast ANN search.
CREATE INDEX IF NOT EXISTS idx_embeddings_vector ON "message_embeddings" USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
