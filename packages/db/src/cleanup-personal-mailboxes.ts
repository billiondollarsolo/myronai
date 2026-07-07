/**
 * Diagnostic + guarded cleanup for orphaned auto-provisioned personal mailboxes.
 *
 * Background: `provisionPersonalMailbox` (apps/api/src/lib/auth-config.ts) creates
 * a `type='personal'` inbox for every signup, with `display_name = user.name ?? user.email`.
 * Integration tests sign up users named "Auto Provd", and past signups may have left
 * orphaned rows (user deleted but mailbox left behind, since the inboxes.user_id FK
 * is ON DELETE SET NULL). These used to leak into every admin's inbox list before the
 * per-user scoping fix in GET /v1/inboxes.
 *
 * Usage (run from repo root):
 *   pnpm db:cleanup-personal                 # dry-run — prints what WOULD be removed
 *   pnpm db:cleanup-personal -- --confirm    # actually delete
 *
 * Selection criteria for deletion:
 *   personal inboxes (type='personal') that are EITHER
 *     - orphaned: user_id IS NULL, OR user_id not present in "user", OR
 *     - test fixtures: the owning user's name = 'Auto Provd'
 *
 * Non-personal mailboxes are never touched. Existing mailbox_aliases rows cascade.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, closeDb } from "./client.js";
import * as schema from "./schema/index.js";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const db = getDb();

  // Candidate personal mailboxes: orphaned OR owned by a test fixture user.
  // We compute the set in SQL so we can report and (if --confirm) delete the
  // same rows. Drizzle doesn't have a clean LEFT JOIN builder for this, so we
  // use a raw query for the selection and the ORM for the delete.
  const candidates = await db.execute<{
    id: string;
    email_address: string;
    display_name: string | null;
    user_id: string | null;
    reason: string;
  }>(sql`
    SELECT i.id, i.email_address, i.display_name, i.user_id,
           CASE
             WHEN i.user_id IS NULL THEN 'user_id is NULL'
             WHEN u.id IS NULL THEN 'user no longer exists'
             WHEN u.name = 'Auto Provd' THEN 'test fixture (Auto Provd)'
           END AS reason
    FROM inboxes i
    LEFT JOIN "user" u ON u.id = i.user_id
    WHERE i.type = 'personal'
      AND (
        i.user_id IS NULL
        OR u.id IS NULL
        OR u.name = 'Auto Provd'
      )
    ORDER BY i.created_at
  `);

  console.log(`\nPersonal-mailbox cleanup — ${candidates.length} candidate(s).`);
  if (candidates.length === 0) {
    console.log("Nothing to do. ✓");
    await closeDb();
    process.exit(0);
  }

  // Summary by reason
  const byReason = new Map<string, number>();
  for (const c of candidates) byReason.set(c.reason, (byReason.get(c.reason) ?? 0) + 1);
  console.log("\nBy reason:");
  for (const [reason, count] of byReason) console.log(`  ${count.toString().padStart(4)}  ${reason}`);

  // Show up to 25 sample rows
  console.log("\nSample rows:");
  for (const c of candidates.slice(0, 25)) {
    console.log(`  ${c.id}  ${c.email_address.padEnd(40)}  ${c.display_name ?? "(no name)"}  [${c.reason}]`);
  }
  if (candidates.length > 25) console.log(`  ... and ${candidates.length - 25} more.`);

  if (!confirm) {
    console.log("\nDry run only — no rows deleted. Re-run with `-- --confirm` to delete them.");
    await closeDb();
    process.exit(0);
  }

  // Delete the candidates. mailbox_aliases cascade via FK ON DELETE CASCADE.
  const ids = candidates.map((c) => c.id);
  // Re-constrain to type='personal' on delete as a safety belt, in case a row
  // changed type between the SELECT and the DELETE.
  const deleted = await db
    .delete(schema.inboxes)
    .where(and(eq(schema.inboxes.type, "personal"), inArray(schema.inboxes.id, ids)))
    .returning({ id: schema.inboxes.id });

  console.log(`\n✓ Deleted ${deleted.length} orphaned/test personal mailbox(es).`);
  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error("Cleanup failed:", err);
  process.exit(1);
});
