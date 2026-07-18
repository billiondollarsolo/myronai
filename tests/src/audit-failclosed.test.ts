/**
 * Fail-closed audit regression tests (AUDIT #7 residual).
 *
 * `recordAudit` already re-throws under AUDIT_FAIL_CLOSED, but the convenience
 * wrapper `auditFromPrincipal` used by every privileged route handler was
 * fire-and-forget (`void recordAudit(...).catch(...)`), swallowing the throw —
 * so NO handler could actually fail closed even with the flag set.
 *
 * These cover the PURE core of that fix:
 *   - `auditFailClosed()`: the env predicate that gates propagation.
 *   - `auditFromPrincipal(..., writer)`: awaitable, with an injectable writer.
 *     A write failure REJECTS only in fail-closed mode; in default mode the
 *     same failure RESOLVES (logged + swallowed) so existing non-awaiting
 *     callers keep today's behavior.
 *
 * Computed specifier import (same convention as approval-invariant.test.ts /
 * audit-fixes.test.ts) so tsc keeps it `any`; tsx runs the real source.
 */
import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const AUDIT_SPEC = path.join(root, "packages/core/src/audit.ts");

const PRINCIPAL = { org_id: "org_1", type: "user" as const, id: "usr_1" };

function setFailClosed(v: string | undefined) {
  if (v === undefined) delete process.env.AUDIT_FAIL_CLOSED;
  else process.env.AUDIT_FAIL_CLOSED = v;
}

describe("audit #7 residual: fail-closed predicate + awaitable auditFromPrincipal", () => {
  const original = process.env.AUDIT_FAIL_CLOSED;
  afterEach(() => setFailClosed(original));

  test("auditFailClosed() reads env: only 1/true enable fail-closed", async () => {
    const { auditFailClosed } = await import(AUDIT_SPEC);
    setFailClosed(undefined);
    assert.equal(auditFailClosed(), false, "unset → default (best-effort)");
    setFailClosed("0");
    assert.equal(auditFailClosed(), false);
    setFailClosed("false");
    assert.equal(auditFailClosed(), false);
    setFailClosed("1");
    assert.equal(auditFailClosed(), true);
    setFailClosed("true");
    assert.equal(auditFailClosed(), true);
  });

  test("default mode: a failing audit writer RESOLVES (never throws)", async () => {
    const { auditFromPrincipal } = await import(AUDIT_SPEC);
    setFailClosed(undefined);
    const failingWriter = async () => {
      throw new Error("db write failed");
    };
    // Must not reject — non-awaiting callers must be unaffected by write loss.
    await assert.doesNotReject(() =>
      auditFromPrincipal(PRINCIPAL, "pod.create", "pod", "pod_1", { name: "x" }, failingWriter),
    );
  });

  test("fail-closed mode (=1): the same failing writer REJECTS", async () => {
    const { auditFromPrincipal } = await import(AUDIT_SPEC);
    setFailClosed("1");
    const failingWriter = async () => {
      throw new Error("db write failed");
    };
    await assert.rejects(
      () => auditFromPrincipal(PRINCIPAL, "pod.create", "pod", "pod_1", { name: "x" }, failingWriter),
      /db write failed/,
    );
  });

  test("fail-closed mode (=true) also rejects on write failure", async () => {
    const { auditFromPrincipal } = await import(AUDIT_SPEC);
    setFailClosed("true");
    const failingWriter = async () => {
      throw new Error("boom");
    };
    await assert.rejects(
      () => auditFromPrincipal(PRINCIPAL, "key.revoke", "api_key", "key_1", undefined, failingWriter),
      /boom/,
    );
  });

  test("a succeeding writer resolves in both modes and maps actor_type", async () => {
    const { auditFromPrincipal } = await import(AUDIT_SPEC);
    const seen: Record<string, unknown>[] = [];
    const okWriter = async (params: Record<string, unknown>) => {
      seen.push(params);
    };
    setFailClosed("1");
    await auditFromPrincipal(PRINCIPAL, "draft.approve", "draft", "d_1", { message_id: "m_1" }, okWriter);
    setFailClosed(undefined);
    await auditFromPrincipal(
      { org_id: "org_2", type: "api_key", id: "key_9" },
      "key.rotate",
      "api_key",
      "key_new",
      undefined,
      okWriter,
    );
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.actor_type, "user");
    assert.equal(seen[0]!.actor_id, "usr_1");
    assert.equal(seen[0]!.action, "draft.approve");
    assert.equal(seen[0]!.target_id, "d_1");
    assert.equal(seen[1]!.actor_type, "api_key");
    assert.equal(seen[1]!.org_id, "org_2");
  });
});

describe("audit #7 residual: privileged route handlers await auditFromPrincipal", () => {
  const readSrc = (rel: string) => readFile(path.join(root, rel), "utf8");

  test("approvals/admin/pods/keys await every auditFromPrincipal call", async () => {
    for (const rel of [
      "apps/api/src/routes/approvals.ts",
      "apps/api/src/routes/admin.ts",
      "apps/api/src/routes/pods.ts",
      "apps/api/src/routes/keys.ts",
    ]) {
      const src = await readSrc(rel);
      const calls = src.match(/auditFromPrincipal\(/g) ?? [];
      const awaited = src.match(/await auditFromPrincipal\(/g) ?? [];
      assert.equal(
        awaited.length,
        calls.length,
        `${rel}: expected all ${calls.length} auditFromPrincipal call(s) to be awaited, got ${awaited.length}`,
      );
      assert.ok(calls.length > 0, `${rel}: expected at least one auditFromPrincipal call`);
    }
  });
});
