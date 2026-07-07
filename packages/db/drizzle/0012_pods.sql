-- Migration 0012: pods (multi-tenancy). pod_id NULL = org-level (default pod).
ALTER TABLE "inboxes"  ADD COLUMN IF NOT EXISTS "pod_id" text REFERENCES "pods"("id") ON DELETE CASCADE;
ALTER TABLE "domains"  ADD COLUMN IF NOT EXISTS "pod_id" text REFERENCES "pods"("id") ON DELETE SET NULL;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "pod_id" text REFERENCES "pods"("id") ON DELETE CASCADE;
ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "pod_id" text;

CREATE INDEX IF NOT EXISTS "idx_inboxes_pod"  ON "inboxes"("pod_id")  WHERE "pod_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "idx_api_keys_pod" ON "api_keys"("pod_id") WHERE "pod_id" IS NOT NULL;
