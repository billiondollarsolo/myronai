import { eq } from "drizzle-orm";
import { getDb, closeDb, schema } from "./index.js";

/**
 * Seeds a default org, admin user, default domain, and a sample agent inbox
 * if none exist. Idempotent — safe to run repeatedly.
 */
async function main() {
  const db = getDb();

  // 1. Default org
  let [org] = await db.select().from(schema.orgs).limit(1);
  if (!org) {
    [org] = await db
      .insert(schema.orgs)
      .values({ id: "org_default", name: "Default Organization", slug: "default" })
      .returning();
    console.log("✓ Created default org:", org.id);
  } else {
    console.log("• Org exists:", org.id);
  }

  // 2. Default domain (from env or placeholder)
  let [domain] = await db.select().from(schema.domains).where(eq(schema.domains.org_id, org.id)).limit(1);
  const domainName = (process.env.DEFAULT_DOMAINS ?? "mail.example.com").split(",")[0]!.trim();
  if (!domain) {
    [domain] = await db
      .insert(schema.domains)
      .values({
        id: "dom_default",
        org_id: org.id,
        name: domainName,
        is_default: true,
        outbound_provider: "log",
      })
      .returning();
    console.log("✓ Created default domain:", domain.name);
  } else {
    console.log("• Domain exists:", domain.name);
  }

  // 3. Admin user (only if no users exist)
  let [user] = await db.select().from(schema.users).where(eq(schema.users.org_id, org.id)).limit(1);
  if (!user) {
    [user] = await db
      .insert(schema.users)
      .values({
        id: "user_admin",
        org_id: org.id,
        email: "admin@example.com",
        name: "Admin",
        role: "admin",
        emailVerified: true,
      })
      .returning();
    console.log("✓ Created admin user:", user.email, "(set a password via the WebUI)");
  } else {
    console.log("• Admin user exists:", user.email);
  }

  // 4. Sample agent + inbox
  let [agent] = await db.select().from(schema.agents).where(eq(schema.agents.org_id, org.id)).limit(1);
  if (!agent) {
    [agent] = await db
      .insert(schema.agents)
      .values({
        id: "agent_sample",
        org_id: org.id,
        name: "Sample Agent",
        description: "A sample agent mailbox for testing",
        status: "active",
      })
      .returning();
    console.log("✓ Created sample agent:", agent.name);
  }

  let [inbox] = await db.select().from(schema.inboxes).where(eq(schema.inboxes.org_id, org.id)).limit(1);
  if (!inbox) {
    [inbox] = await db
      .insert(schema.inboxes)
      .values({
        id: "inbox_sample",
        org_id: org.id,
        domain_id: domain.id,
        email_address: `agent@${domain.name}`,
        local_part: "agent",
        agent_id: agent?.id ?? null,
        display_name: "Sample Agent Inbox",
      })
      .returning();
    console.log("✓ Created sample inbox:", inbox.email_address);
  }

  // 5. Default approval policy (require approval for external sends)
  let [policy] = await db.select().from(schema.approval_policies).where(eq(schema.approval_policies.org_id, org.id)).limit(1);
  if (!policy) {
    await db
      .insert(schema.approval_policies)
      .values({
        id: "policy_default",
        org_id: org.id,
        name: "Default — approve external sends",
        scope: "org",
        rules: [
          {
            conditions: [{ field: "recipient_is_external", op: "true" }],
            effect: "require_approval",
            reason: "External recipients require human approval",
          },
        ],
        default_effect: "allow",
        is_active: true,
      })
      .returning();
    console.log("✓ Created default approval policy");
  }

  console.log("\nSeed complete.");
  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
