import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MyronAIClient } from "@myronai/sdk";
import { API_URL, setupTestContext, waitForApi, type TestContext } from "./helpers.js";

/**
 * Pod (multi-tenancy) isolation tests. The security guarantee: a pod-scoped API
 * key can only see/create/touch resources in its own pod; an org-level key sees
 * everything.
 *
 * Prereq: the running stack (docker test stack + host api/worker/smtp).
 */
describe("pods: tenant isolation", () => {
  let ctx: TestContext;
  const DB_URL = process.env.DATABASE_URL ?? "postgres://myronai:myronai@localhost:9550/myronai";

  before(async () => {
    await waitForApi();
    ctx = await setupTestContext(); // org-level admin key + org_default
  });
  after(async () => {
    await ctx?.cleanup();
  });

  const admin = () => new MyronAIClient({ apiKey: ctx.apiKey, baseUrl: API_URL });

  async function createPod(name: string): Promise<string> {
    const res = await fetch(`${API_URL}/v1/pods`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({ name }),
    });
    assert.equal(res.status, 201, `create pod ${name}`);
    return ((await res.json()) as { id: string }).id;
  }

  // Provision a pod-scoped admin key directly in the DB (key creation is a
  // human-session action; the raw insert mirrors the test-context admin key).
  async function provisionPodKey(podId: string): Promise<string> {
    const key = `myronai_live_${createHash("sha256").update(`${podId}-${Math.random()}`).digest("hex").slice(0, 32)}`;
    const hash = createHash("sha256").update(key).digest("hex");
    const sql = (await import("postgres")).default(DB_URL);
    await sql`
      INSERT INTO api_keys (id, org_id, pod_id, name, key_hash, prefix, scopes, role, created_at)
      VALUES (${`key_pod_${podId.slice(0, 10)}_${Date.now()}`}, 'org_default', ${podId}, 'pod-key', ${hash},
        ${key.slice(0, 14) + "…"}, ARRAY[]::text[], 'admin', now())
    `;
    await sql.end();
    return key;
  }

  test("pod-scoped key is isolated from other pods; org key sees all", async () => {
    const podA = await createPod(`pod-A-${Date.now()}`);
    const podB = await createPod(`pod-B-${Date.now()}`);
    const keyA = await provisionPodKey(podA);
    const clientA = new MyronAIClient({ apiKey: keyA, baseUrl: API_URL });

    // Pod-A key creates an inbox → stamped into pod A.
    const inboxA = await clientA.inboxes.create({ display_name: "A mailbox" });
    assert.equal((inboxA as unknown as { pod_id: string }).pod_id, podA, "inbox created by pod-A key is in pod A");

    // Org-level admin creates an inbox in pod B (via explicit pod_id).
    const inboxB = await admin().inboxes.create({ display_name: "B mailbox", pod_id: podB } as never);
    assert.equal((inboxB as unknown as { pod_id: string }).pod_id, podB, "admin can target a pod");

    // (1) Pod-A key lists only pod-A inboxes.
    const listA = await clientA.inboxes.list();
    const idsA = listA.items.map((i) => i.id);
    assert.ok(idsA.includes(inboxA.id), "pod-A key sees its own inbox");
    assert.ok(!idsA.includes(inboxB.id), "pod-A key does NOT see pod-B inbox");

    // (2) Pod-A key cannot GET a pod-B inbox → 403.
    const crossGet = await fetch(`${API_URL}/v1/inboxes/${inboxB.id}`, { headers: { authorization: `Bearer ${keyA}` } });
    assert.equal(crossGet.status, 403, "cross-pod inbox get is forbidden");

    // (3) Pod-A key cannot read pod-B messages → 403.
    const crossMsgs = await fetch(`${API_URL}/v1/inboxes/${inboxB.id}/messages`, { headers: { authorization: `Bearer ${keyA}` } });
    assert.equal(crossMsgs.status, 403, "cross-pod message list is forbidden");

    // (4) Org-level admin sees both inboxes.
    const listAll = await admin().inboxes.list();
    const allIds = listAll.items.map((i) => i.id);
    assert.ok(allIds.includes(inboxA.id) && allIds.includes(inboxB.id), "org key sees all pods");

    // (5) Pod-scoped key cannot manage pods.
    const podMgmt = await fetch(`${API_URL}/v1/pods`, { headers: { authorization: `Bearer ${keyA}` } });
    assert.equal(podMgmt.status, 403, "pod-scoped key cannot list/manage pods");
  });
});
