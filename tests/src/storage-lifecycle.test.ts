/**
 * Storage-lifecycle regression (pass-2 #5 residual): reaping a domain's DMARC
 * storage must also delete the corresponding dmarc_reports rows. Otherwise the
 * blob is gone but the row survives with a now-dangling raw_xml_ref — a
 * row-without-blob leak (the reverse of the blob-without-row bug already fixed).
 *
 * These cover the PURE / injectable core the wiring depends on, so they run
 * without Postgres: `dmarcReapPlan` (which keys/ids to reap) and
 * `reapDmarcReports` (delete blobs + rows, paired) with a real LocalStore blob
 * plus a spy row-deleter. The db-backed `deleteStorageForDomain` glue that
 * supplies the real row-delete callback needs the full stack to exercise.
 *
 * Computed specifier imports so tsc keeps them `any` (same convention as
 * audit-fixes.test.ts); tsx runs the real shipped source.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GC_SPEC = path.join(root, "apps/api/src/lib/storage-gc.ts");
const STORAGE_SPEC = path.join(root, "packages/storage/src/index.ts");

describe("pass-2 #5 residual: DMARC reap deletes rows, not just blobs", () => {
  test("dmarcReapPlan pairs blob keys with the report ids to delete", async () => {
    const { dmarcReapPlan } = await import(GC_SPEC);
    const plan = dmarcReapPlan([
      { id: "dmarc_1", raw_xml_ref: "dmarc/a.xml" },
      { id: "dmarc_2", raw_xml_ref: null }, // parsed report, blob pruned/never stored
      { id: "dmarc_3", raw_xml_ref: "" }, // empty ref is not a real blob
      { id: "dmarc_4", raw_xml_ref: "dmarc/d.xml" },
    ]);
    // Only real blob keys are reaped from storage…
    assert.deepEqual(plan.blobKeys, ["dmarc/a.xml", "dmarc/d.xml"]);
    // …but every selected row must be deleted, else a null/empty-ref row for a
    // torn-down domain lingers. Row-set === reaped-set keeps the two in sync.
    assert.deepEqual(plan.reportIds, ["dmarc_1", "dmarc_2", "dmarc_3", "dmarc_4"]);
  });

  test("reapDmarcReports removes the blob AND deletes the matching rows", async () => {
    process.env.DATABASE_URL ??= "postgres://localhost/myronai_test";
    process.env.BETTER_AUTH_SECRET ??= "test-secret-for-unit-storage-lifecycle-32!!";
    delete process.env.S3_ACCESS_KEY; // force LocalStore
    delete process.env.S3_SECRET_KEY;

    const { getStore } = await import(STORAGE_SPEC);
    const { reapDmarcReports } = await import(GC_SPEC);
    const store = getStore();

    const key = `dmarc/${Date.now()}-report.xml`;
    await store.put(key, Buffer.from("<feedback/>"), "application/xml");
    assert.ok(await store.get(key));

    const deleted: string[][] = [];
    await reapDmarcReports(
      [
        { id: "rpt_live", raw_xml_ref: key },
        { id: "rpt_noref", raw_xml_ref: null },
      ],
      store,
      async (ids: string[]) => {
        deleted.push(ids);
      },
    );

    // Blob reaped from storage…
    await assert.rejects(() => store.get(key), /ENOENT|not found|no such file/i);
    // …and the rows whose blobs we reaped are deleted in the same pass. Without
    // this, rpt_live keeps a dangling raw_xml_ref pointing at a deleted blob.
    assert.equal(deleted.length, 1);
    assert.deepEqual(deleted[0], ["rpt_live", "rpt_noref"]);
  });

  test("reapDmarcReports skips the row-delete when there are no reports", async () => {
    const { getStore } = await import(STORAGE_SPEC);
    const { reapDmarcReports } = await import(GC_SPEC);
    let called = false;
    await reapDmarcReports([], getStore(), async () => {
      called = true;
    });
    assert.equal(called, false, "no reports → no row-delete call");
  });

  test("reapDmarcReports is best-effort: a failing row-delete never throws", async () => {
    const { getStore } = await import(STORAGE_SPEC);
    const { reapDmarcReports } = await import(GC_SPEC);
    // A DB hiccup on the row-delete must not break the surrounding delete flow.
    await reapDmarcReports(
      [{ id: "rpt_1", raw_xml_ref: null }],
      getStore(),
      async () => {
        throw new Error("db down");
      },
    );
  });
});
