-- Migration 0002: Human RBAC — global roles (owner/admin/member) + per-agent
-- assignments (agent_admin/approver/viewer).

-- Expand the users.role enum to include 'owner'. The first user / billing owner
-- gets 'owner'; admins manage everything except billing/org deletion; members
-- are scoped via user_agent_roles.
DO $$
BEGIN
  -- Drop + recreate the check constraint to allow the new enum value.
  ALTER TABLE "user" DROP CONSTRAINT IF EXISTS user_role_check;
END $$;
-- (text columns with app-level enums don't have a DB CHECK by default in our
--  schema, so this is a no-op safety net.)

-- Per-agent role assignments: scopes a member's inbox visibility + approval
-- authority to specific agents.
CREATE TABLE IF NOT EXISTS "user_agent_roles" (
  "id" text PRIMARY KEY NOT NULL,
  "org_id" text NOT NULL REFERENCES "orgs"("id") ON DELETE cascade,
  "user_id" text NOT NULL REFERENCES "user"("id") ON DELETE cascade,
  "agent_id" text NOT NULL REFERENCES "agents"("id") ON DELETE cascade,
  "role" text DEFAULT 'viewer' NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  UNIQUE("user_id", "agent_id")
);
CREATE INDEX IF NOT EXISTS idx_uar_user ON "user_agent_roles"("user_id");
CREATE INDEX IF NOT EXISTS idx_uar_agent ON "user_agent_roles"("agent_id");
CREATE INDEX IF NOT EXISTS idx_uar_org ON "user_agent_roles"("org_id");
