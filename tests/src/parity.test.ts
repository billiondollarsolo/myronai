import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import nodemailer from "nodemailer";
import { MyronAIClient } from "@myronai/sdk";
import { enqueue, QUEUES } from "@myronai/queue";
import {
  API_URL,
  SMTP_HOST,
  SMTP_PORT,
  setupTestContext,
  waitForApi,
  pollUntil,
  sleep,
  type TestContext,
} from "./helpers.js";

/**
 * AgentMail-parity feature tests. Covers the features added in the parity
 * workstream: reply-all, scheduled send, batch thread ops, richer list/search
 * filters, directional lists, inbound verdicts, domain.verified, webhook inbox
 * filtering, and the metrics API.
 *
 * Prereq: the same running stack as index.ts (docker compose test stack + host
 * API/worker/smtp on 9554/9555).
 */
describe("MyronAI parity features", () => {
  let ctx: TestContext;
  let client: MyronAIClient;

  before(async () => {
    await waitForApi();
    ctx = await setupTestContext();
    client = new MyronAIClient({ apiKey: ctx.apiKey, baseUrl: API_URL });
  });

  after(async () => {
    await ctx?.cleanup();
  });

  /** Receive an inbound message and return its stored form. */
  async function receiveInbound(opts: { from: string; cc?: string[]; subject: string; text: string }) {
    const transport = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: false });
    await transport.sendMail({
      from: opts.from,
      to: ctx.inboxEmail,
      cc: opts.cc,
      subject: opts.subject,
      text: opts.text,
    });
    const thread = await pollUntil(async () => {
      const threads = await client.messages.list(ctx.inboxId);
      return threads.items.find((t) => t.subject.includes(opts.subject));
    }, 15_000);
    const full = await client.messages.getThread(thread!.id);
    return full.messages[full.messages.length - 1]!;
  }

  // ── P0.1 reply-all ─────────────────────────────────────────────────────────
  test("reply-all targets sender + original recipients, minus own address", async () => {
    const inbound = await receiveInbound({
      from: "outsider@example.com",
      cc: ["colleague@example.com"],
      subject: `ReplyAll ${Date.now()}`,
      text: "please reply to everyone",
    });

    // reply-all with no explicit recipients → server computes the set.
    const res = (await client.messages.replyAll(inbound.id, { text: "replying to all" })) as {
      to: string[];
      cc: string[];
      status?: string;
    };

    // The recipient set is present whether it went out (allow) or was held (draft).
    // Inbound ingest folds envelope recipients into to_addresses, so the original
    // Cc may land in To — assert on the combined recipient set.
    const all = [...res.to, ...(res.cc ?? [])].map((s) => s.toLowerCase());
    assert.ok(all.includes("outsider@example.com"), "reply-all includes the original sender");
    assert.ok(all.includes("colleague@example.com"), "reply-all includes the other original recipient");
    assert.ok(!all.includes(ctx.inboxEmail.toLowerCase()), "reply-all excludes our own inbox address");
  });

  test("plain reply defaults recipients to the sender only", async () => {
    const inbound = await receiveInbound({
      from: "solo@example.com",
      cc: ["bystander@example.com"],
      subject: `PlainReply ${Date.now()}`,
      text: "reply to me only",
    });
    const res = (await client.messages.reply(inbound.id, { text: "just you" })) as {
      to: string[];
      cc: string[];
    };
    const to = res.to.map((s) => s.toLowerCase());
    assert.ok(to.includes("solo@example.com"), "reply goes to the original sender");
    assert.ok(!(res.cc ?? []).map((s) => s.toLowerCase()).includes("bystander@example.com"), "plain reply drops the Cc");
  });

  // ── P2.3 webhook inbox filtering ─────────────────────────────────────────────
  test("webhook inbox_ids filter: only matching-inbox events are delivered", async () => {
    // Catcher server records which webhook ids fired.
    const hits: Record<string, number> = {};
    const server = http.createServer((req, res) => {
      let bodyStr = "";
      req.on("data", (d) => (bodyStr += d));
      req.on("end", () => {
        const label = req.headers["x-test-label"] as string | undefined;
        // We can't set custom headers on outbound webhooks, so tag by URL path.
        const key = (req.url ?? "/").replace(/^\//, "");
        hits[key] = (hits[key] ?? 0) + 1;
        res.writeHead(200);
        res.end("ok");
        void label;
        void bodyStr;
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as AddressInfo).port;

    // Webhook A: filtered to our inbox → should fire. Webhook B: filtered to a
    // different (nonexistent) inbox → should NOT fire.
    const mk = async (path: string, inboxIds: string[]) => {
      const res = await fetch(`${API_URL}/v1/webhooks`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
        body: JSON.stringify({ url: `http://127.0.0.1:${port}/${path}`, events: ["message.received"], inbox_ids: inboxIds }),
      });
      return (await res.json()) as { id: string };
    };
    const whA = await mk("A", [ctx.inboxId]);
    const whB = await mk("B", ["inbox_does_not_exist"]);

    try {
      await receiveInbound({ from: "hook@example.com", subject: `Hook ${Date.now()}`, text: "trigger webhook" });
      // Allow delivery to flow.
      await pollUntil(async () => (hits["A"] ? true : null), 15_000);
      await sleep(1000);
      assert.ok((hits["A"] ?? 0) >= 1, "webhook filtered to our inbox fires");
      assert.equal(hits["B"] ?? 0, 0, "webhook filtered to another inbox does not fire");
    } finally {
      await fetch(`${API_URL}/v1/webhooks/${whA.id}`, { method: "DELETE", headers: { authorization: `Bearer ${ctx.apiKey}` } });
      await fetch(`${API_URL}/v1/webhooks/${whB.id}`, { method: "DELETE", headers: { authorization: `Bearer ${ctx.apiKey}` } });
      server.close();
    }
  });

  // ── P1.6 domain.verified is a valid subscribable event ───────────────────────
  test("domain.verified is an accepted webhook event", async () => {
    const res = await fetch(`${API_URL}/v1/webhooks`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({ url: "http://127.0.0.1:1/nope", events: ["domain.verified"] }),
    });
    assert.equal(res.status, 201, "webhook subscribing to domain.verified is accepted");
    const wh = (await res.json()) as { id: string };
    await fetch(`${API_URL}/v1/webhooks/${wh.id}`, { method: "DELETE", headers: { authorization: `Bearer ${ctx.apiKey}` } });
  });

  // ── P1.1 scheduled send ──────────────────────────────────────────────────────
  test("scheduled draft dispatches after send_at", async () => {
    const sendAt = new Date(Date.now() + 1500).toISOString();
    const draft = (await client.drafts.create(ctx.inboxId, {
      to: [ctx.inboxEmail],
      subject: `Scheduled ${Date.now()}`,
      text: "sent from the future",
      send_at: sendAt,
    })) as unknown as { id: string; send_status: string; state: string };
    assert.equal(draft.send_status, "scheduled", "draft is scheduled");
    assert.equal(draft.state, "draft");

    // Wait past send_at, then trigger a housekeeping tick (cron would too, but slower).
    await sleep(2000);
    await enqueue(QUEUES.housekeeping, {});

    const done = await pollUntil(async () => {
      const d = (await client.drafts.get(draft.id)) as unknown as { send_status: string; state: string };
      return d.send_status === "sent" ? d : null;
    }, 20_000);
    assert.equal(done!.state, "sent", "scheduled draft transitioned to sent");
  });

  test("scheduled draft can be cancelled before send_at", async () => {
    const draft = (await client.drafts.create(ctx.inboxId, {
      to: [ctx.inboxEmail],
      subject: `Cancelable ${Date.now()}`,
      text: "cancel me",
      send_at: new Date(Date.now() + 60_000).toISOString(),
    })) as unknown as { id: string; send_status: string };
    assert.equal(draft.send_status, "scheduled");
    const updated = (await client.drafts.update(draft.id, { send_at: null })) as unknown as { send_status: string | null };
    assert.equal(updated.send_status, null, "cancelling clears the schedule");
  });

  test("scheduled send rejects a past send_at", async () => {
    await assert.rejects(
      () => client.drafts.create(ctx.inboxId, {
        to: [ctx.inboxEmail],
        subject: "Past",
        text: "nope",
        send_at: new Date(Date.now() - 1000).toISOString(),
      }),
      /future/i,
    );
  });

  // ── P1.2 batch thread ops ────────────────────────────────────────────────────
  test("batch-update applies labels to many threads; batch-get returns them", async () => {
    const a = await receiveInbound({ from: "batch1@example.com", subject: `Batch1 ${Date.now()}`, text: "one" });
    const b = await receiveInbound({ from: "batch2@example.com", subject: `Batch2 ${Date.now()}`, text: "two" });
    const ids = [a.thread_id, b.thread_id];

    const upd = await client.threads.batchUpdate(ids, { add_labels: ["important"], starred: true });
    assert.equal(upd.count, 2, "both threads updated");

    const got = await client.threads.batchGet([...ids, "thread_not_real"]);
    assert.equal(got.total, 2, "batch-get returns only the accessible/real threads");
    for (const t of got.items as unknown as { labels: string[]; starred: boolean }[]) {
      assert.ok(t.labels.includes("important"), "label applied");
      assert.equal(t.starred, true, "starred applied");
    }
  });

  // ── P1.5 list filters + search highlights ────────────────────────────────────
  test("message list filters by sender substring", async () => {
    const marker = `Filter${Date.now()}`;
    await receiveInbound({ from: `uniquesender-${marker}@example.com`, subject: `Sub ${marker}`, text: "hi" });
    await receiveInbound({ from: "other@example.com", subject: `Other ${marker}`, text: "hi" });

    const needle = `uniquesender-${marker}`.toLowerCase();
    const filtered = await client.messages.list(ctx.inboxId, { sender: needle });
    assert.ok(filtered.items.length >= 1, "sender filter returns the matching thread");
    assert.ok(
      filtered.items.every((t) => (t.participants ?? []).some((pp) => pp.toLowerCase().includes(needle))),
      "every result actually contains the sender",
    );
  });

  test("search returns match highlights", async () => {
    const token = `zephyrquux${Date.now()}`;
    await receiveInbound({ from: "hl@example.com", subject: `Highlight ${token}`, text: `body mentions ${token} once` });
    await sleep(800);
    const res = (await fetch(`${API_URL}/v1/messages/search?q=${token}`, {
      headers: { authorization: `Bearer ${ctx.apiKey}` },
    }).then((r) => r.json())) as { items: { highlights?: { field: string; snippet: string }[] }[] };
    const withHl = res.items.find((it) => (it.highlights ?? []).some((h) => h.snippet.includes("<mark>")));
    assert.ok(withHl, "at least one hit has a <mark> highlight");
  });

  // ── P1.4 directional allow/block lists ───────────────────────────────────────
  test("send-block list rejects a blocked recipient domain", async () => {
    const dom = `blocked-${Date.now()}.example`;
    const entry = (await client.lists.add("send", "block", dom)) as { id: string };
    try {
      await assert.rejects(
        () => client.messages.send(ctx.inboxId, { to: [`someone@${dom}`], subject: "blocked", text: "no" }),
        (err: Error & { status?: number }) => err.status === 403,
        "sending to a send-blocked domain is forbidden",
      );
      // A non-blocked recipient still works (returns a message or pending draft).
      const ok = await client.messages.send(ctx.inboxId, { to: [ctx.inboxEmail], subject: "allowed", text: "yes" });
      assert.ok((ok as { id: string }).id, "non-blocked recipient still sends");
    } finally {
      await client.lists.remove("send", "block", entry.id);
    }
  });

  test("receive-block: blocked mail is segregated, hidden by default, shown with include_blocked", async () => {
    const dom = `spammer-${Date.now()}.example`;
    const entry = (await client.lists.add("receive", "block", dom, { inboxId: ctx.inboxId })) as { id: string };
    try {
      const transport = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: false });
      const subject = `Blocked ${Date.now()}`;
      await transport.sendMail({ from: `evil@${dom}`, to: ctx.inboxEmail, subject, text: "spam" });
      // Wait for ingest to store it (segregated as blocked).
      await sleep(2500);

      const def = await client.messages.list(ctx.inboxId, { limit: 50 });
      assert.ok(!def.items.some((t) => t.subject.includes(subject)), "blocked mail hidden from default list");

      const withBlocked = await client.messages.list(ctx.inboxId, { limit: 50, include_blocked: true });
      const found = withBlocked.items.find((t) => t.subject.includes(subject));
      assert.ok(found, "blocked mail visible with include_blocked");
      assert.ok((found!.labels ?? []).includes("blocked"), "thread carries the 'blocked' verdict label");
    } finally {
      await client.lists.remove("receive", "block", entry.id, ctx.inboxId);
    }
  });

  // ── P2.2 metrics API ─────────────────────────────────────────────────────────
  test("usage metrics report counts", async () => {
    const res = await client.metrics.usage(["inbox_count", "message_count"]);
    assert.ok(typeof res.usage.inbox_count === "number", "inbox_count is a number");
    assert.ok(res.usage.inbox_count >= 1, "at least our test inbox counts");
    assert.ok(typeof res.usage.message_count === "number");
  });

  test("event metrics return time buckets", async () => {
    const res = await client.metrics.events({ period: 3600 });
    assert.equal(res.period, 3600);
    assert.ok(Array.isArray(res.buckets), "buckets is an array");
  });

  // ── P2.5 attachment SSRF guard ───────────────────────────────────────────────
  test("attachment url pointing at a private address is rejected", async () => {
    await assert.rejects(
      () => client.messages.send(ctx.inboxId, {
        to: [ctx.inboxEmail],
        subject: "ssrf",
        text: "x",
        attachments: [{ filename: "x.bin", url: "http://169.254.169.254/latest/meta-data/" }],
      }),
      /private address|failed|fetch/i,
      "SSRF-guarded fetch rejects a metadata-endpoint URL",
    );
  });

  // ── P2.6 domain zone-file ────────────────────────────────────────────────────
  test("domain zone-file renders BIND records", async () => {
    const domains = (await fetch(`${API_URL}/v1/admin/domains`, {
      headers: { authorization: `Bearer ${ctx.apiKey}` },
    }).then((r) => r.json())) as { items?: { id: string }[] } | { id: string }[];
    const list = Array.isArray(domains) ? domains : domains.items ?? [];
    if (list.length === 0) return; // no domains seeded; nothing to render
    const zone = await fetch(`${API_URL}/v1/admin/domains/${list[0]!.id}/zone-file`, {
      headers: { authorization: `Bearer ${ctx.apiKey}` },
    }).then((r) => r.text());
    assert.ok(zone.includes("IN\tTXT"), "zone file contains TXT records");
    assert.ok(zone.includes("v=spf1"), "zone file contains the SPF record");
    assert.ok(zone.includes("_dmarc"), "zone file contains the DMARC record");
  });

  // ── P2.7 cursor pagination ───────────────────────────────────────────────────
  test("page_token walks threads without overlap or gaps", async () => {
    // Seed 3 distinct threads.
    const base = Date.now();
    for (let i = 0; i < 3; i++) {
      await receiveInbound({ from: `pager${i}@example.com`, subject: `Pager ${base}-${i}`, text: `body ${i}` });
    }
    const mine = (t: { subject: string }) => t.subject.includes(`Pager ${base}-`);

    // Page size 1, walk via next_page_token; collect ids.
    const seen: string[] = [];
    let token: string | null | undefined;
    for (let guard = 0; guard < 10; guard++) {
      const page: { items: { id: string; subject: string }[]; next_page_token: string | null } =
        await client.messages.list(ctx.inboxId, { limit: 1, ...(token ? { page_token: token } : {}) });
      for (const t of page.items) if (mine(t)) seen.push(t.id);
      token = page.next_page_token;
      if (!token) break;
    }
    const distinct = new Set(seen);
    assert.equal(distinct.size, seen.length, "no duplicate threads across pages");
    assert.ok(distinct.size >= 3, "all seeded threads were paged through");
  });

  // ── P3.5 authenticated SMTP submission ───────────────────────────────────────
  test("SMTP submission with API-key auth sends outbound", async () => {
    const subject = `Submit ${Date.now()}`;
    const transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: false,
      auth: { user: ctx.inboxEmail, pass: ctx.apiKey },
    });
    await transport.sendMail({ from: ctx.inboxEmail, to: ctx.inboxEmail, subject, text: "sent over SMTP submission" });

    // The submission is created as an outbound message → appears in the Sent folder.
    const found = await pollUntil(async () => {
      const sent = await client.messages.list(ctx.inboxId, { folder: "sent" });
      return sent.items.find((t) => t.subject.includes(subject));
    }, 15_000);
    assert.ok(found, "submitted message appears in Sent");
  });

  test("SMTP submission rejects a bad API key", async () => {
    const transport = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: false,
      auth: { user: ctx.inboxEmail, pass: "myronai_live_totally_wrong" },
    });
    await assert.rejects(
      () => transport.sendMail({ from: ctx.inboxEmail, to: ctx.inboxEmail, subject: "nope", text: "x" }),
      "bad API key is rejected at AUTH",
    );
  });

  // ── P3.1 machine-readable descriptors ────────────────────────────────────────
  test("/openapi.json lists registered routes (no drift)", async () => {
    const spec = (await fetch(`${API_URL}/openapi.json`).then((r) => r.json())) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    };
    assert.ok(spec.openapi.startsWith("3."), "is an OpenAPI 3.x doc");
    // Key routes added in this workstream must appear in the spec.
    assert.ok(spec.paths["/v1/messages/{id}/reply-all"], "reply-all present");
    assert.ok(spec.paths["/v1/metrics/usage"], "metrics present");
    assert.ok(spec.paths["/v1/lists/{direction}/{type}"], "lists present");
    assert.ok(spec.paths["/v1/inboxes"], "inboxes present");
  });

  test("/llms.txt is a text endpoint listing routes", async () => {
    const txt = await fetch(`${API_URL}/llms.txt`).then((r) => r.text());
    assert.ok(txt.includes("MyronAI"), "has a title");
    assert.ok(txt.includes("POST /v1/messages/:id/reply-all"), "lists reply-all");
    assert.ok(txt.includes("/openapi.json"), "points to the machine spec");
  });

  // ── P2.4 WS event-type filtering ─────────────────────────────────────────────
  test("WS subscribe with event_types only delivers matching events", async () => {
    const url = new URL(API_URL);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/v1/stream";
    url.searchParams.set("ticket", ctx.apiKey);
    const ws = new WebSocket(url.toString());
    const received: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("ws open timeout")), 5000);
      ws.onopen = () => { clearTimeout(t); resolve(); };
      ws.onerror = () => { clearTimeout(t); reject(new Error("ws error")); };
    });
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(typeof e.data === "string" ? e.data : "");
        if (m.type && m.type !== "subscribed") received.push(m.type);
      } catch { /* ignore */ }
    };
    // Subscribe to this inbox but only message.received events.
    ws.send(JSON.stringify({ type: "subscribe", inbox_id: ctx.inboxId, event_types: ["message.received"] }));
    await sleep(300);

    await receiveInbound({ from: "wsfilter@example.com", subject: `WSFilter ${Date.now()}`, text: "ws event filter" });
    await sleep(2500);
    ws.close();

    assert.ok(received.includes("message.received"), "subscribed event is delivered");
    assert.ok(!received.includes("thread.created") && !received.includes("thread.updated"), "unsubscribed thread events are filtered out");
  });
});
