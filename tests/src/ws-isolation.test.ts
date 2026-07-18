/**
 * WebSocket cross-org isolation (AUDIT_RECOMMENDATIONS_2.md #3 residual):
 * the subscribe gate must enforce the ORG boundary for EVERY principal —
 * including admin/owner sessions and org-wide API keys whose `inboxIds` and
 * `podInboxSet` are BOTH null. Without it a socket could `subscribe` to an
 * `inbox:<id>` in another org (cross-org live-mail leak).
 *
 * These cover the PURE decision `canSubscribeInbox`, which the wireUp gate
 * calls with the DB-resolved inbox org/pod. Computed specifier import so tsc
 * keeps it `any` (same convention as approval-invariant.test.ts); tsx runs the
 * real source.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS_SPEC = path.join(root, "apps/api/src/lib/ws.ts");

describe("ws cross-org subscribe isolation: canSubscribeInbox", () => {
  test("(a) admin/org-wide (inboxIds null) may subscribe to a SAME-org inbox", async () => {
    const { canSubscribeInbox } = await import(WS_SPEC);
    assert.equal(
      canSubscribeInbox(
        { orgId: "org_1", inboxIds: null, podInboxSet: null },
        { inboxId: "inb_1", inboxOrgId: "org_1", inboxPodId: null },
      ),
      true,
    );
  });

  test("(a) admin/org-wide (inboxIds null) may NOT subscribe to a FOREIGN-org inbox", async () => {
    const { canSubscribeInbox } = await import(WS_SPEC);
    assert.equal(
      canSubscribeInbox(
        { orgId: "org_1", inboxIds: null, podInboxSet: null },
        { inboxId: "inb_foreign", inboxOrgId: "org_2", inboxPodId: null },
      ),
      false,
    );
  });

  test("fail closed when the inbox org cannot be resolved (missing inbox)", async () => {
    const { canSubscribeInbox } = await import(WS_SPEC);
    assert.equal(
      canSubscribeInbox(
        { orgId: "org_1", inboxIds: null, podInboxSet: null },
        { inboxId: "inb_missing", inboxOrgId: null, inboxPodId: null },
      ),
      false,
    );
    // No connection org resolved → also fail closed.
    assert.equal(
      canSubscribeInbox(
        { orgId: null, inboxIds: null, podInboxSet: null },
        { inboxId: "inb_1", inboxOrgId: "org_1", inboxPodId: null },
      ),
      false,
    );
  });

  test("(b) restricted principal limited to its inboxIds (within its own org)", async () => {
    const { canSubscribeInbox } = await import(WS_SPEC);
    const conn = { orgId: "org_1", inboxIds: ["inb_1"], podInboxSet: null };
    assert.equal(
      canSubscribeInbox(conn, { inboxId: "inb_1", inboxOrgId: "org_1", inboxPodId: null }),
      true,
    );
    assert.equal(
      canSubscribeInbox(conn, { inboxId: "inb_2", inboxOrgId: "org_1", inboxPodId: null }),
      false,
    );
    // Even a listed inbox id is rejected if it resolves to a foreign org.
    assert.equal(
      canSubscribeInbox(conn, { inboxId: "inb_1", inboxOrgId: "org_2", inboxPodId: null }),
      false,
    );
  });

  test("(c) pod-scoped principal limited to its pod's inboxes", async () => {
    const { canSubscribeInbox } = await import(WS_SPEC);
    const conn = { orgId: "org_1", inboxIds: null, podInboxSet: new Set(["inb_pod"]) };
    assert.equal(
      canSubscribeInbox(conn, { inboxId: "inb_pod", inboxOrgId: "org_1", inboxPodId: "pod_1" }),
      true,
    );
    assert.equal(
      canSubscribeInbox(conn, { inboxId: "inb_other", inboxOrgId: "org_1", inboxPodId: "pod_2" }),
      false,
    );
  });
});
