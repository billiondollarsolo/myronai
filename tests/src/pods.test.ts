import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { MyronAIClient } from "@myronai/sdk";
import { API_URL, SMTP_HOST, SMTP_PORT, setupTestContext, waitForApi, type TestContext } from "./helpers.js";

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

    // (6) Adversarial-pass vectors: aggregate + config endpoints don't leak cross-pod.
    const authA = { authorization: `Bearer ${keyA}` };

    // Webhooks: create one in pod A via admin key + pod_id? webhooks stamp the
    // creator's pod, so create via keyA → pod A; via admin → org-level. A pod-A
    // key must not see the admin's org-level webhook. Create both, then list.
    const whAdmin = await fetch(`${API_URL}/v1/webhooks`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({ url: "http://127.0.0.1:1/org", events: ["message.received"] }),
    }).then((r) => r.json()) as { id: string };
    const whA = await fetch(`${API_URL}/v1/webhooks`, {
      method: "POST", headers: { "content-type": "application/json", ...authA },
      body: JSON.stringify({ url: "http://127.0.0.1:1/podA", events: ["message.received"] }),
    }).then((r) => r.json()) as { id: string };
    const whList = await fetch(`${API_URL}/v1/webhooks`, { headers: authA }).then((r) => r.json()) as { items: { id: string }[] };
    const whIds = whList.items.map((w) => w.id);
    assert.ok(whIds.includes(whA.id) && !whIds.includes(whAdmin.id), "pod-A key sees only its own webhooks");
    // ...and cannot delete the org-level webhook.
    const whDel = await fetch(`${API_URL}/v1/webhooks/${whAdmin.id}`, { method: "DELETE", headers: authA });
    const stillThere = (await fetch(`${API_URL}/v1/webhooks`, { headers: { authorization: `Bearer ${ctx.apiKey}` } }).then((r) => r.json()) as { items: { id: string }[] }).items.some((w) => w.id === whAdmin.id);
    assert.ok(stillThere, "pod-A key cannot delete an org-level webhook");
    void whDel;

    // Metrics: usage counts are pod-scoped (inbox_count == 1, only pod-A's inbox);
    // event metrics are refused for pod keys.
    const usage = await fetch(`${API_URL}/v1/metrics/usage?types=inbox_count`, { headers: authA }).then((r) => r.json()) as { usage: { inbox_count: number } };
    assert.equal(usage.usage.inbox_count, 1, "pod-A usage counts only its own inbox");
    const evMetrics = await fetch(`${API_URL}/v1/metrics/events`, { headers: authA });
    assert.equal(evMetrics.status, 403, "pod key is refused org-level event metrics");

    // Org-level lists are refused for pod keys.
    const orgList = await fetch(`${API_URL}/v1/lists/send/block`, { headers: authA });
    assert.equal(orgList.status, 403, "pod key cannot touch org-level lists");

    // Inbox-scoped lists on a pod-B inbox are forbidden for pod-A (get/post/delete).
    const bList = await fetch(`${API_URL}/v1/inboxes/${inboxB.id}/lists/send/block`, { headers: authA });
    assert.equal(bList.status, 403, "pod-A cannot read pod-B inbox lists");
    const bDel = await fetch(`${API_URL}/v1/inboxes/${inboxB.id}/lists/send/block/lst_whatever`, { method: "DELETE", headers: authA });
    assert.equal(bDel.status, 403, "pod-A cannot delete pod-B inbox list entries");

    // (7) SMTP submission: a pod-A key cannot authenticate AS a pod-B inbox.
    const t = nodemailer.createTransport({
      host: SMTP_HOST, port: SMTP_PORT, secure: false,
      auth: { user: inboxB.email_address, pass: keyA },
    });
    await assert.rejects(
      () => t.sendMail({ from: inboxB.email_address, to: "x@example.com", subject: "cross-pod submit", text: "no" }),
      "pod-A key cannot submit as a pod-B inbox over SMTP",
    );

    // (8) WebSocket: a pod-A key cannot subscribe to a pod-B inbox channel.
    const wsUrl = new URL(API_URL);
    wsUrl.protocol = "ws:";
    wsUrl.pathname = "/v1/stream";
    wsUrl.searchParams.set("ticket", keyA);
    const ws = new WebSocket(wsUrl.toString());
    const wsErr = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), 5000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "subscribe", inbox_id: inboxB.id }));
      ws.onmessage = (e) => {
        const m = JSON.parse(typeof e.data === "string" ? e.data : "");
        if (m.type === "error") { clearTimeout(timer); resolve(m.message ?? "error"); }
        if (m.type === "subscribed") { clearTimeout(timer); resolve("subscribed"); }
      };
    });
    ws.close();
    assert.match(wsErr, /different pod/i, "pod-A key is rejected subscribing to a pod-B inbox");

    // Cleanup the pod-A webhook (org one belongs to admin, cleaned with ctx).
    await fetch(`${API_URL}/v1/webhooks/${whA.id}`, { method: "DELETE", headers: authA });
  });
});
