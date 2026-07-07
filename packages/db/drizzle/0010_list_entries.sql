-- Migration 0010: directional allow/block lists.
CREATE TABLE IF NOT EXISTS "list_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE CASCADE,
  "inbox_id" text REFERENCES "inboxes"("id") ON DELETE CASCADE,
  "direction" text NOT NULL,
  "type" text NOT NULL,
  "entry" text NOT NULL,
  "entry_type" text NOT NULL,
  "reason" text,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

-- Unique per scope+direction+type+entry. NULLs are distinct in a plain unique
-- index, so use COALESCE to treat org-wide (inbox_id IS NULL) entries as unique.
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_list_entry"
  ON "list_entries"("org_id", COALESCE("inbox_id", ''), "direction", "type", "entry");
