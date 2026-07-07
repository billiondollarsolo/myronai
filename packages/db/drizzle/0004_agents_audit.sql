-- Migration 0004: Agent service-account fields, API key enhancements, event_log.

-- ── agents: service-account columns ────────────────────────────────────────
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "slug" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "avatar_color" text;
ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "last_active_at" timestamptz;

-- ── api_keys: rotation, fingerprint, rate-limit, IP allow-list ─────────────
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "fingerprint" text;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rate_limit_per_minute" integer;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "ip_allow_list" text[];
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "rotated_from" text;

-- ── event_log: high-volume message/API events (admin-toggleable) ───────────
-- Separate from audit_log (permanent, always-on). This is opt-in per org.
CREATE TABLE IF NOT EXISTS "event_log" (
  "id" bigserial PRIMARY KEY,
  "org_id" text NOT NULL,
  "category" text NOT NULL,
  "event_type" text NOT NULL,
  "actor_type" text,
  "actor_id" text,
  "target_type" text,
  "target_id" text,
  "ip" text,
  "user_agent" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_log_org_time ON "event_log"("org_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS idx_event_log_category ON "event_log"("org_id", "category", "created_at" DESC);
CREATE INDEX IF NOT EXISTS idx_event_log_actor ON "event_log"("actor_type", "actor_id", "created_at" DESC);
