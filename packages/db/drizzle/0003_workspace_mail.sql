-- Migration 0003: Workspace Mail — aliases, mail groups, catch-all, mailbox types.
-- Adds user ownership, alias table, group tables, and catch-all support.

-- ── inboxes: add ownership + type + group + catch-all ──────────────────────
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "user_id" text REFERENCES "user"("id") ON DELETE SET NULL;
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "type" text DEFAULT 'shared' NOT NULL;
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "group_id" text;
ALTER TABLE "inboxes" ADD COLUMN IF NOT EXISTS "is_catch_all" boolean DEFAULT false NOT NULL;

-- Data migration: set type from existing agent_id presence
UPDATE "inboxes" SET "type" = 'agent' WHERE "agent_id" IS NOT NULL;
UPDATE "inboxes" SET "type" = 'shared' WHERE "agent_id" IS NULL AND "type" = 'shared';
CREATE INDEX IF NOT EXISTS idx_inboxes_user ON "inboxes"("user_id");
CREATE INDEX IF NOT EXISTS idx_inboxes_type ON "inboxes"("org_id", "type");

-- ── mailbox_aliases: one mailbox receives at multiple addresses ────────────
CREATE TABLE IF NOT EXISTS "mailbox_aliases" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "mailbox_id" text NOT NULL REFERENCES "inboxes"("id") ON DELETE cascade,
  "email_address" text NOT NULL UNIQUE,
  "domain_id" text NOT NULL REFERENCES "domains"("id") ON DELETE restrict,
  "type" text DEFAULT 'alias' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aliases_mailbox ON "mailbox_aliases"("mailbox_id");
CREATE INDEX IF NOT EXISTS idx_aliases_address ON "mailbox_aliases"("email_address");
CREATE INDEX IF NOT EXISTS idx_aliases_domain ON "mailbox_aliases"("domain_id");

-- ── mail_groups: distribution lists + shared mailboxes ─────────────────────
CREATE TABLE IF NOT EXISTS "mail_groups" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "name" text NOT NULL,
  "mailbox_id" text NOT NULL REFERENCES "inboxes"("id") ON DELETE cascade,
  "distribution_mode" text DEFAULT 'shared' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mailgroups_org ON "mail_groups"("org_id");

-- ── mail_group_members ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "mail_group_members" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "group_id" text NOT NULL REFERENCES "mail_groups"("id") ON DELETE cascade,
  "user_id" text REFERENCES "user"("id") ON DELETE cascade,
  "mailbox_id" text REFERENCES "inboxes"("id") ON DELETE cascade,
  "role" text DEFAULT 'member' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "mgm_user_or_mailbox" CHECK ("user_id" IS NOT NULL OR "mailbox_id" IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_mgm_group ON "mail_group_members"("group_id");
CREATE INDEX IF NOT EXISTS idx_mgm_user ON "mail_group_members"("user_id");

-- ── domains: add catch-all inbox ───────────────────────────────────────────
ALTER TABLE "domains" ADD COLUMN IF NOT EXISTS "catch_all_inbox_id" text REFERENCES "inboxes"("id") ON DELETE SET NULL;
