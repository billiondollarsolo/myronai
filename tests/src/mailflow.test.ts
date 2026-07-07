import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import nodemailer from "nodemailer";
import { MyronAIClient } from "@myronai/sdk";
import {
  API_URL,
  SMTP_HOST,
  SMTP_PORT,
  setupTestContext,
  waitForApi,
  pollUntil,
  type TestContext,
} from "./helpers.js";

/**
 * End-to-end mail-flow integration test. Exercises the full inbound → threaded
 * → outbound loop against a running MyronAI stack, plus the negative (unknown
 * recipient discarded) and gated scanner (GTUBE spam / EICAR virus) paths.
 *
 * Prereq: the same running stack as index.ts / parity.test.ts —
 *   docker compose -f docker/docker-compose.test.yml up -d && pnpm dev
 * with DEFAULT_OUTBOUND_PROVIDER=log (default). The scanner block only runs
 * when SPAM_SCANNERS is set; otherwise it is skipped, never failed.
 */

// Mailpit REST API: only assert against it when the outbound provider is
// actually the mailpit SMTP relay. With the default log provider, outbound is
// verified via the Sent folder instead. Gate on an explicit opt-in so the
// assertion never fails on a log-provider stack.
const MAILPIT_URL = process.env.MAILPIT_URL ?? "http://localhost:9553";
const MAILPIT_ENABLED = (process.env.DEFAULT_OUTBOUND_PROVIDER ?? "log").toLowerCase() === "mailpit";

// Scanner block is opt-in: real spam/virus scanners must be wired via
// SPAM_SCANNERS (e.g. "rspamd" or "rspamd,clamav") on the worker.
const SCANNERS = process.env.SPAM_SCANNERS?.trim();
const SCANNERS_ENABLED = !!SCANNERS;
const CLAMAV_ENABLED = !!SCANNERS && SCANNERS.split(",").map((s) => s.trim()).includes("clamav");

// GTUBE — the standard SpamAssassin/rspamd spam test string. Any scanner worth
// the name flags a message containing it as spam.
const GTUBE = "XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X";
// EICAR — the standard antivirus test signature. ClamAV flags it as a virus,
// which the ingest worker maps to a reject action (message dropped, not stored).
const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

describe("mail flow: inbound → threaded → outbound", () => {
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

  const smtp = () => nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: false });

  // ── 1. INBOUND: an SMTP message lands, stored + threaded ────────────────────
  // Threading state shared with test 2 (they run in order within the suite).
  let firstThreadId: string;
  let firstMessageIdHeader: string;
  const firstMessageId = `<mailflow-first-${Date.now()}@example.com>`;
  const firstSubject = `Mailflow inbound ${Date.now()}`;

  test("inbound SMTP message is stored and threaded", async () => {
    await smtp().sendMail({
      from: "sender@example.com",
      to: ctx.inboxEmail,
      subject: firstSubject,
      text: "This is the first message in the mail-flow thread.",
      messageId: firstMessageId,
    });

    // Poll (bounded) until the thread appears.
    const thread = await pollUntil(async () => {
      const threads = await client.messages.list(ctx.inboxId);
      return threads.items.find((t) => t.subject.includes(firstSubject));
    }, 15_000);
    assert.ok(thread, "inbound message should be stored and listed");
    assert.ok(thread!.id.startsWith("thr_"), "thread has an id (message was threaded)");
    firstThreadId = thread!.id;

    // Fetch the full thread and assert on the stored message.
    const full = await client.messages.getThread(firstThreadId);
    const msg = full.messages[full.messages.length - 1]!;
    assert.equal(msg.subject, firstSubject, "stored subject matches what was sent");
    assert.equal(msg.direction, "inbound", "message is inbound");
    assert.ok(msg.thread_id, "message carries a thread_id");
    assert.match(msg.text_body ?? "", /first message in the mail-flow thread/, "body was stored");
    assert.ok(msg.message_id_header, "inbound message preserved its Message-ID header");
    firstMessageIdHeader = msg.message_id_header!;
  });

  // ── 2. THREADING: a reply (In-Reply-To) lands in the SAME thread ────────────
  test("reply with In-Reply-To lands in the same thread", async () => {
    assert.ok(firstThreadId && firstMessageIdHeader, "depends on the inbound test");
    const replySubject = `Re: ${firstSubject}`;

    await smtp().sendMail({
      from: "sender@example.com",
      to: ctx.inboxEmail,
      subject: replySubject,
      text: "This is a reply and should thread with the original.",
      messageId: `<mailflow-reply-${Date.now()}@example.com>`,
      inReplyTo: firstMessageIdHeader,
      references: firstMessageIdHeader,
    });

    // Poll (bounded) until the same thread has grown to 2 messages.
    const grown = await pollUntil(async () => {
      const full = await client.messages.getThread(firstThreadId);
      return full.messages.length >= 2 ? full : null;
    }, 15_000);
    assert.ok(grown, "reply should be added to the existing thread");
    assert.equal(grown!.id, firstThreadId, "reply threaded into the ORIGINAL thread id");

    const reply = grown!.messages[grown!.messages.length - 1]!;
    assert.equal(reply.thread_id, firstThreadId, "reply message shares the original thread_id");
    assert.equal(
      reply.in_reply_to,
      firstMessageIdHeader,
      "reply's In-Reply-To points at the original message-id",
    );
  });

  // ── 3. OUTBOUND: API send reaches a sent/queued state (mailpit gated) ───────
  test("outbound send reaches a sent/queued state", async () => {
    const subject = `Mailflow outbound ${Date.now()}`;
    // Self-send to an internal recipient → allowed by the default seed policy.
    const result = (await client.messages.send(ctx.inboxId, {
      to: [ctx.inboxEmail],
      subject,
      text: "Outbound body from the mail-flow test.",
    })) as { id: string; status?: string };
    assert.ok(result.id, "send returns an object with an id");

    // The outbound message must reach the Sent folder in a terminal-ish state.
    const sent = await pollUntil(async () => {
      const list = await client.messages.list(ctx.inboxId, { folder: "sent" });
      return list.items.find((t) => t.subject.includes(subject));
    }, 15_000);
    assert.ok(sent, "outbound message appears in the Sent folder");

    // Assert the underlying message row reached a sent/queued/delivered status.
    const full = await client.messages.getThread(sent!.id);
    const out = full.messages.find((m) => m.direction === "outbound" && m.subject.includes(subject));
    assert.ok(out, "an outbound message row exists for the send");
    assert.ok(
      ["queued", "sent", "delivered", "received"].includes(out!.status),
      `outbound status is sent/queued (got ${out!.status})`,
    );

    // IF (and only if) the stack relays through mailpit, assert mailpit captured
    // it. On the default log provider this block is skipped, not failed.
    if (MAILPIT_ENABLED) {
      const captured = await pollUntil(async () => {
        const res = await fetch(`${MAILPIT_URL}/api/v1/messages`);
        if (!res.ok) return null;
        const body = (await res.json()) as { messages: { Subject: string }[] };
        return body.messages.find((m) => m.Subject.includes(subject)) ?? null;
      }, 15_000);
      assert.ok(captured, "mailpit captured the outbound message");
    }
  });

  // ── 4. NEGATIVE: unknown recipient at a routable domain is discarded ────────
  test("mail to an unknown address is not stored (no_inbox / discarded)", async () => {
    const subject = `Mailflow unknown ${Date.now()}`;
    // A routable domain (mail.example.com / dom_default) but a local-part with no
    // inbox, no alias, and no catch-all → the ingest worker returns no_inbox and
    // discards the message. It must never surface in our inbox.
    const unknown = `nobody-${Date.now()}@mail.example.com`;
    const sentinelSubject = `Mailflow sentinel ${Date.now()}`;
    // Send the unknown-recipient message FIRST, then a known-good sentinel to our
    // own inbox. Asserting a non-event can't rely on a fixed sleep (a slow worker
    // would false-pass). Instead we wait for the sentinel: once it's stored,
    // ingest has necessarily drained past the earlier message, so the earlier
    // message's absence is a real discard rather than lag.
    await smtp().sendMail({
      from: "sender@example.com",
      to: unknown,
      subject,
      text: "Nobody should receive this.",
    });
    await smtp().sendMail({
      from: "sender@example.com",
      to: ctx.inboxEmail,
      subject: sentinelSubject,
      text: "Sentinel — proves ingest drained past the unknown-recipient message.",
    });

    // Bounded wait for the sentinel to land (proves the worker processed past it).
    await pollUntil(async () => {
      const list = await client.messages.list(ctx.inboxId, { limit: 100 });
      return list.items.find((t) => t.subject.includes(sentinelSubject)) ?? null;
    }, 15_000);

    // Now the unknown-recipient message must NOT be stored anywhere in our inbox
    // (including spam/blocked/unauthenticated segregation).
    const all = await client.messages.list(ctx.inboxId, {
      limit: 100,
      include_spam: true,
      include_blocked: true,
      include_unauthenticated: true,
    });
    assert.ok(
      !all.items.some((t) => t.subject.includes(subject)),
      "message to an unknown address is discarded, not stored",
    );

    // And a global search must not surface it either.
    const search = await client.messages.search(subject);
    assert.ok(
      !search.items.some((m) => m.subject.includes(subject)),
      "discarded message is not searchable",
    );
  });

  // ── 5. SCANNERS (gated on SPAM_SCANNERS) ────────────────────────────────────
  test("GTUBE test string is flagged as spam", { skip: SCANNERS_ENABLED ? false : "SPAM_SCANNERS not set" }, async () => {
    const subject = `Mailflow GTUBE ${Date.now()}`;
    await smtp().sendMail({
      from: "spammer@example.com",
      to: ctx.inboxEmail,
      subject,
      text: `Definitely spam. ${GTUBE}`,
    });

    // Spam is segregated out of the default list; it shows up under the spam
    // folder / include_spam and the thread carries the 'spam' verdict label.
    const spam = await pollUntil(async () => {
      const list = await client.messages.list(ctx.inboxId, { include_spam: true, limit: 50 });
      return list.items.find((t) => t.subject.includes(subject));
    }, 15_000);
    assert.ok(spam, "GTUBE message is stored (segregated as spam)");
    assert.ok((spam!.labels ?? []).includes("spam"), "thread carries the 'spam' verdict label");

    // ...and it must be segregated OUT of the default (non-spam) list.
    const def = await client.messages.list(ctx.inboxId, { limit: 50 });
    assert.ok(
      !def.items.some((t) => t.subject.includes(subject)),
      "spam is excluded from the default list",
    );
  });

  test("EICAR test string is rejected and not stored", { skip: CLAMAV_ENABLED ? false : "clamav not in SPAM_SCANNERS" }, async () => {
    const subject = `Mailflow EICAR ${Date.now()}`;
    const sentinelSubject = `Mailflow eicar-sentinel ${Date.now()}`;
    await smtp().sendMail({
      from: "attacker@example.com",
      to: ctx.inboxEmail,
      subject,
      text: `Virus test. ${EICAR}`,
    });
    // Sentinel after the virus: when it lands, ingest has drained past the EICAR
    // message, so the virus's absence is a real reject (not a slow worker).
    await smtp().sendMail({
      from: "sender@example.com",
      to: ctx.inboxEmail,
      subject: sentinelSubject,
      text: "Sentinel — proves ingest drained past the EICAR message.",
    });
    await pollUntil(async () => {
      const list = await client.messages.list(ctx.inboxId, { limit: 100 });
      return list.items.find((t) => t.subject.includes(sentinelSubject)) ?? null;
    }, 15_000);

    // A virus (reject-action scanner) is dropped WITHOUT storing — no message
    // row is ever created, even in the spam/blocked segregated views.
    const all = await client.messages.list(ctx.inboxId, {
      limit: 100,
      include_spam: true,
      include_blocked: true,
      include_unauthenticated: true,
    });
    assert.ok(
      !all.items.some((t) => t.subject.includes(subject)),
      "EICAR/virus message is rejected and not stored",
    );
  });
});
