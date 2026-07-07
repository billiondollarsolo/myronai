-- Migration 0006: Admin gaps — DKIM rotation + Return-Path + suppressions + DMARC reports.
-- Supports ADMIN_GAPS.md workstreams B (bounce/complaint), C (deliverability).

-- ── domains: DKIM rotation grace window + custom Return-Path/bounce domain ────
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "dkim_previous_selector" text;
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "dkim_previous_private_key" text;
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "dkim_previous_public_key" text;
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "dkim_rotated_at" timestamp with time zone;
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "return_path_domain" text;

-- ── suppressions: recipients we will not send to ─────────────────────────────
CREATE TABLE IF NOT EXISTS "suppressions" (
  "id" text PRIMARY KEY,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "recipient_email" text NOT NULL,
  "reason" text NOT NULL,
  "provider" text,
  "provider_message_id" text,
  "bounce_type" text,
  "diagnostic_code" text,
  "source" text NOT NULL DEFAULT 'provider',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone
);

CREATE INDEX IF NOT EXISTS "idx_suppressions_org_recipient"
  ON "suppressions"("org_id", "recipient_email");
CREATE INDEX IF NOT EXISTS "idx_suppressions_org"
  ON "suppressions"("org_id");
CREATE INDEX IF NOT EXISTS "idx_suppressions_active"
  ON "suppressions"("org_id", "recipient_email")
  WHERE "expires_at" IS NULL;

-- ── dmarc_reports: parsed aggregate (rua) reports ────────────────────────────
CREATE TABLE IF NOT EXISTS "dmarc_reports" (
  "id" text PRIMARY KEY,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "domain" text NOT NULL,
  "reporting_org" text,
  "report_id" text,
  "begin_date" timestamp with time zone,
  "end_date" timestamp with time zone,
  "policy_published" jsonb,
  "total_messages" integer NOT NULL DEFAULT 0,
  "passed_spf" integer NOT NULL DEFAULT 0,
  "passed_dkim" integer NOT NULL DEFAULT 0,
  "failed" integer NOT NULL DEFAULT 0,
  "records" jsonb NOT NULL DEFAULT '[]',
  "raw_xml_ref" text,
  "received_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "idx_dmarc_reports_org_domain"
  ON "dmarc_reports"("org_id", "domain", "received_at" DESC);
