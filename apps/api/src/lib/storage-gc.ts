/**
 * Reap object-storage blobs before DB rows cascade away (GDPR / retention).
 * Best-effort: failures are logged and never throw so delete handlers stay reliable.
 *
 * Pure key-reaping is injectable (`store` arg) for unit tests without Postgres.
 *
 * DMARC reports are org+domain scoped (not per-inbox). Never reap a domain's
 * DMARC blobs when sibling inboxes still exist on that domain.
 */
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { getStore, type ObjectStore } from "@myronai/storage";

/** Minimal store surface used by GC (LocalStore/S3Store both implement this). */
export type StorageDeleter = Pick<ObjectStore, "delete" | "get" | "put">;

/**
 * Delete the given object keys from the store. Best-effort, never throws.
 * Exported pure entry point — tests put a blob, call this, assert get fails.
 */
export async function deleteStorageKeys(
  keys: (string | null | undefined)[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  const unique = [...new Set(keys.filter((k): k is string => typeof k === "string" && k.length > 0))];
  await Promise.all(
    unique.map((k) =>
      store.delete(k).catch((e) => {
        console.warn(`[storage-gc] delete failed for ${k}:`, e instanceof Error ? e.message : e);
      }),
    ),
  );
}

/** Delete raw EML + attachment objects for the given message ids. */
export async function deleteStorageForMessages(
  messageIds: string[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  if (messageIds.length === 0) return;
  try {
    const msgs = await db
      .select({ raw_eml_ref: schema.messages.raw_eml_ref })
      .from(schema.messages)
      .where(inArray(schema.messages.id, messageIds));
    const atts = await db
      .select({ storage_key: schema.attachments.storage_key })
      .from(schema.attachments)
      .where(inArray(schema.attachments.message_id, messageIds));
    await deleteStorageKeys([...msgs.map((m) => m.raw_eml_ref), ...atts.map((a) => a.storage_key)], store);
  } catch (e) {
    console.warn("[storage-gc] deleteStorageForMessages failed:", e instanceof Error ? e.message : e);
  }
}

/** Resolve thread → messages, then reap storage. */
export async function deleteStorageForThreads(
  threadIds: string[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  if (threadIds.length === 0) return;
  try {
    const msgs = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(inArray(schema.messages.thread_id, threadIds));
    await deleteStorageForMessages(
      msgs.map((m) => m.id),
      store,
    );
  } catch (e) {
    console.warn("[storage-gc] deleteStorageForThreads failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Reap message + attachment blobs for the given inboxes.
 * DMARC raw_xml is only reaped when NO sibling inboxes remain on the domain
 * (DMARC is domain-scoped, not inbox-scoped).
 */
export async function deleteStorageForInboxes(
  inboxIds: string[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  if (inboxIds.length === 0) return;
  try {
    const msgs = await db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(inArray(schema.messages.inbox_id, inboxIds));
    await deleteStorageForMessages(
      msgs.map((m) => m.id),
      store,
    );

    // Only reap domain-level DMARC when this delete removes the last inbox(es)
    // for that domain — never when siblings remain.
    const inboxRows = await db
      .select({
        domain_id: schema.inboxes.domain_id,
        org_id: schema.inboxes.org_id,
      })
      .from(schema.inboxes)
      .where(inArray(schema.inboxes.id, inboxIds));

    const domainIds = [...new Set(inboxRows.map((r) => r.domain_id).filter(Boolean) as string[])];
    for (const domainId of domainIds) {
      const sample = inboxRows.find((r) => r.domain_id === domainId);
      if (!sample) continue;

      const siblings = await db
        .select({ id: schema.inboxes.id })
        .from(schema.inboxes)
        .where(
          and(
            eq(schema.inboxes.domain_id, domainId),
            eq(schema.inboxes.org_id, sample.org_id),
            notInArray(schema.inboxes.id, inboxIds),
          ),
        )
        .limit(1);

      if (siblings.length > 0) continue; // other inboxes still own the domain's DMARC

      const domain = (
        await db
          .select({ name: schema.domains.name, org_id: schema.domains.org_id })
          .from(schema.domains)
          .where(eq(schema.domains.id, domainId))
          .limit(1)
      )[0];
      if (!domain) continue;
      await deleteStorageForDomain(domain.org_id, domain.name, store);
    }
  } catch (e) {
    console.warn("[storage-gc] deleteStorageForInboxes failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Reap plan for a set of DMARC report rows: the object-storage blob keys to
 * delete AND the report-row ids that must be deleted alongside them. Reaping a
 * blob without its row leaves a dangling raw_xml_ref (a row-without-blob leak —
 * the reverse of a blob-without-row leak); pairing them keeps the two in sync.
 * Every selected row id is returned (even null/empty-ref rows) so a torn-down
 * domain's reports don't linger, while only real keys are handed to storage.
 * Pure — unit-testable without Postgres.
 */
export function dmarcReapPlan(
  reports: { id: string; raw_xml_ref?: string | null }[],
): { blobKeys: string[]; reportIds: string[] } {
  const blobKeys = reports
    .map((r) => r.raw_xml_ref)
    .filter((k): k is string => typeof k === "string" && k.length > 0);
  const reportIds = reports.map((r) => r.id).filter((id): id is string => typeof id === "string" && id.length > 0);
  return { blobKeys, reportIds };
}

/**
 * Reap a set of DMARC report rows end-to-end: delete their raw_xml blobs, then
 * delete the rows via `deleteRows`. Both operate on the SAME selected rows, so
 * neither a dangling row nor an orphaned blob is left behind. Best-effort —
 * never throws, so a storage or DB hiccup can't break the surrounding delete
 * flow. Injectable (`store` + `deleteRows`) so it unit-tests without Postgres.
 */
export async function reapDmarcReports(
  reports: { id: string; raw_xml_ref?: string | null }[],
  store: StorageDeleter,
  deleteRows: (reportIds: string[]) => Promise<void>,
): Promise<void> {
  const { blobKeys, reportIds } = dmarcReapPlan(reports);
  await deleteStorageKeys(blobKeys, store);
  if (reportIds.length === 0) return;
  try {
    await deleteRows(reportIds);
  } catch (e) {
    console.warn("[storage-gc] reapDmarcReports row delete failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Reap all DMARC raw_xml blobs for an org domain (domain teardown / last inbox)
 * AND delete the now-orphaned dmarc_reports rows, so no row is left pointing at
 * a reaped blob. Deletes exactly the rows we selected+reaped (by id, not by
 * org+domain) so a report arriving mid-teardown isn't dropped without its blob
 * being reaped — that would re-introduce a blob-without-row leak.
 */
export async function deleteStorageForDomain(
  orgId: string,
  domainName: string,
  store: StorageDeleter = getStore(),
): Promise<void> {
  try {
    const reports = await db
      .select({ id: schema.dmarc_reports.id, raw_xml_ref: schema.dmarc_reports.raw_xml_ref })
      .from(schema.dmarc_reports)
      .where(and(eq(schema.dmarc_reports.org_id, orgId), eq(schema.dmarc_reports.domain, domainName)));
    await reapDmarcReports(reports, store, async (reportIds) => {
      await db.delete(schema.dmarc_reports).where(inArray(schema.dmarc_reports.id, reportIds));
    });
  } catch (e) {
    console.warn("[storage-gc] deleteStorageForDomain failed:", e instanceof Error ? e.message : e);
  }
}

/** Reap DMARC raw XML blobs for report rows (by id). */
export async function deleteStorageForDmarcReports(
  reportIds: string[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  if (reportIds.length === 0) return;
  try {
    const rows = await db
      .select({ raw_xml_ref: schema.dmarc_reports.raw_xml_ref })
      .from(schema.dmarc_reports)
      .where(inArray(schema.dmarc_reports.id, reportIds));
    await deleteStorageKeys(
      rows.map((r) => r.raw_xml_ref),
      store,
    );
  } catch (e) {
    console.warn("[storage-gc] deleteStorageForDmarcReports failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Reap DMARC storage when given known raw_xml_ref keys (no DB). Used when the
 * caller already loaded refs (or for unit tests that put a blob then reap).
 */
export async function deleteDmarcRawXmlRefs(
  refs: (string | null | undefined)[],
  store: StorageDeleter = getStore(),
): Promise<void> {
  await deleteStorageKeys(refs, store);
}
