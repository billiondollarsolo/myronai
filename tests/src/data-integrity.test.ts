/**
 * Data-integrity regression tests (AUDIT_RECOMMENDATIONS_2.md #6 ingest robustness,
 * #7 attachment storage-key uniqueness).
 *
 * Covers the PURE core the ingest wiring depends on:
 *   (1) syntheticMessageId — a stable dedup id synthesized for headerless mail:
 *       deterministic for identical content, distinct for different content, and
 *       never null (so the partial unique index still de-dupes redeliveries).
 *   (2) needsSideEffects — the "should re-run downstream" decision on the
 *       duplicate/existing-row path: run forwards/webhooks/metering exactly when
 *       side_effects_done is not yet true (crash-after-insert recovery).
 *
 * Computed-specifier imports so tsc keeps them `any` (same convention as
 * audit-fixes.test.ts / approval-invariant.test.ts); tsx runs the real source.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Import the PURE dedup helpers module (not ingest.ts) — importing ingest.ts
// pulls in BullMQ/Redis and opens a live connection that hangs the test process.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const INGEST_SPEC = path.join(root, "apps/worker/src/workers/ingest-dedup.ts");

describe("ingest #6a: synthetic message id for headerless mail", () => {
  test("syntheticMessageId is deterministic for identical content", async () => {
    const { syntheticMessageId } = await import(INGEST_SPEC);
    const a = syntheticMessageId({
      from: "alice@acme.com",
      subject: "hello",
      date: "2026-07-17T00:00:00.000Z",
      body: "the body",
    });
    const b = syntheticMessageId({
      from: "alice@acme.com",
      subject: "hello",
      date: "2026-07-17T00:00:00.000Z",
      body: "the body",
    });
    assert.equal(a, b, "same content → same synthetic id");
    // Never null/empty — the partial unique index requires a non-empty header.
    assert.ok(typeof a === "string" && a.length > 0);
  });

  test("syntheticMessageId differs for different content", async () => {
    const { syntheticMessageId } = await import(INGEST_SPEC);
    const base = { from: "alice@acme.com", subject: "hello", date: "2026-07-17T00:00:00.000Z", body: "the body" };
    const a = syntheticMessageId(base);
    assert.notEqual(a, syntheticMessageId({ ...base, body: "a different body" }));
    assert.notEqual(a, syntheticMessageId({ ...base, from: "bob@acme.com" }));
    assert.notEqual(a, syntheticMessageId({ ...base, subject: "goodbye" }));
  });

  test("syntheticMessageId prefers the raw EML when provided (byte-stable across retries)", async () => {
    const { syntheticMessageId } = await import(INGEST_SPEC);
    const raw = Buffer.from("From: a@b.com\r\nSubject: x\r\n\r\nhi there\r\n");
    const a = syntheticMessageId({ raw, from: "ignored", subject: "ignored", body: "ignored" });
    const b = syntheticMessageId({ raw: Buffer.from(raw), from: "other", subject: "other", body: "other" });
    assert.equal(a, b, "same raw bytes → same id regardless of parsed hints");
    assert.notEqual(a, syntheticMessageId({ raw: Buffer.from("From: a@b.com\r\n\r\ndifferent\r\n") }));
  });
});

describe("ingest #6b: at-least-once side-effect recovery decision", () => {
  test("needsSideEffects is true when side_effects_done=false, false when true", async () => {
    const { needsSideEffects } = await import(INGEST_SPEC);
    assert.equal(needsSideEffects({ side_effects_done: false }), true, "not yet run → re-run");
    assert.equal(needsSideEffects({ side_effects_done: true }), false, "already run → skip");
  });

  test("needsSideEffects defaults to true for missing/legacy rows", async () => {
    const { needsSideEffects } = await import(INGEST_SPEC);
    // Pre-migration rows (column absent) and null must fail safe toward running.
    assert.equal(needsSideEffects({}), true);
    assert.equal(needsSideEffects({ side_effects_done: null }), true);
    assert.equal(needsSideEffects(null), true);
    assert.equal(needsSideEffects(undefined), true);
  });
});
