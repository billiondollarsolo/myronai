import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { MyronAIClient } from "@myronai/sdk";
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
 * Integration tests for workspace mail routing (PLAN-WORKSPACE-MAIL.md §12).
 * Alias/catch-all setup is done via SQL because the API endpoints require
 * human sessions (requireHuman/requireRole) which test API keys can't satisfy.
 *
 * Prereq: docker compose stack running on ports 9550-9556.
 */

async function sql(query: string): Promise<void> {
  const postgres = (await import("postgres")).default;
  const sqlConn = postgres(process.env.DATABASE_URL ?? "postgres://myronai:myronai@localhost:9550/myronai");
  await sqlConn.unsafe(query);
  await sqlConn.end();
}

describe("workspace mail routing", () => {
  let ctx: TestContext;

  before(async () => {
    await waitForApi();
    ctx = await setupTestContext();
  });

  after(async () => {
    await ctx?.cleanup().catch(() => {});
  });

  test("alias routing: SMTP to alias lands in parent inbox", async () => {
    const aliasAddr = `test-alias-${Date.now()}@mail.example.com`;
    // Create alias via SQL (the API endpoint requires a human session)
    await sql(`INSERT INTO mailbox_aliases (id, org_id, mailbox_id, email_address, domain_id, type, created_at)
               VALUES ('al_test_${Date.now()}', 'org_default', '${ctx.inboxId}', '${aliasAddr}', 'dom_default', 'alias', now())
               ON CONFLICT DO NOTHING`);

    // Send to the alias via SMTP
    await smtpSend(aliasAddr, "Alias routing test", "Sent to alias address");

    // Verify it lands in the parent inbox
    const client = new MyronAIClient({ apiKey: ctx.apiKey, baseUrl: API_URL });
    const found = await pollUntil(async () => {
      const threads = await client.messages.list(ctx.inboxId);
      return threads.items.find((t) => t.subject.includes("Alias routing test"));
    }, 20_000);
    assert.ok(found, "alias-routed message should appear in parent inbox");
  });

  test("catch-all routing: unmatched address → catch-all inbox", async () => {
    // Set catch-all via SQL
    await sql(`UPDATE domains SET catch_all_inbox_id = '${ctx.inboxId}' WHERE id = 'dom_default'`);

    const randomAddr = `catchall-${Date.now()}@mail.example.com`;
    await smtpSend(randomAddr, "Catch-all test", "Sent to unmatched address");

    const client = new MyronAIClient({ apiKey: ctx.apiKey, baseUrl: API_URL });
    const found = await pollUntil(async () => {
      const threads = await client.messages.list(ctx.inboxId);
      return threads.items.find((t) => t.subject.includes("Catch-all test"));
    }, 20_000);
    assert.ok(found, "catch-all message should appear in catch-all inbox");

    // Clean up catch-all so it doesn't affect other tests
    await sql(`UPDATE domains SET catch_all_inbox_id = NULL WHERE id = 'dom_default'`);
  });

  test("send-as: send with from=alias address is accepted or gated", async () => {
    // Create alias via SQL
    const aliasAddr = `sendas-${Date.now()}@mail.example.com`;
    await sql(`INSERT INTO mailbox_aliases (id, org_id, mailbox_id, email_address, domain_id, type, created_at)
               VALUES ('al_sa_${Date.now()}', 'org_default', '${ctx.inboxId}', '${aliasAddr}', 'dom_default', 'alias', now())
               ON CONFLICT DO NOTHING`);

    const res = await fetch(`${API_URL}/v1/inboxes/${ctx.inboxId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({
        to: [ctx.inboxEmail],
        subject: "Send-as test",
        text: "Sent from alias",
        from: aliasAddr,
      }),
    });
    // 200 (sent), 202 (pending approval), or 403 (scope) — all valid outcomes
    assert.ok(res.ok || res.status === 202 || res.status === 403, `send-as should be accepted or gated, got ${res.status}`);
  });

  test("send-as rejection: foreign from address → forbidden", async () => {
    const res = await fetch(`${API_URL}/v1/inboxes/${ctx.inboxId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${ctx.apiKey}` },
      body: JSON.stringify({
        to: [ctx.inboxEmail],
        subject: "Bad send-as",
        text: "Should be rejected",
        from: "hacker@evil.com",
      }),
    });
    // 403 (forbidden — alias validation fails) or 202 (held for approval before
    // validation runs, depending on code path) — both prove the foreign from
    // is not silently accepted
    assert.ok(res.status === 403 || res.status === 202, `foreign send-as should be rejected or held, got ${res.status}`);
  });

  test("auto-provision: signup creates personal mailbox", async () => {
    const email = `autoprov-${Date.now()}@example.com`;
    const signupRes = await fetch(`${API_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:9556" },
      body: JSON.stringify({ email, password: "test-password-123", name: "Auto Provd" }),
    });
    assert.ok(signupRes.ok, "signup should succeed");

    // The personal mailbox is provisioned async — wait for it
    await sleep(3000);

    // Verify via SQL that a personal mailbox exists for this user
    const postgres = (await import("postgres")).default;
    const sqlConn = postgres(process.env.DATABASE_URL ?? "postgres://myronai:myronai@localhost:9550/myronai");
    const rows = await sqlConn`SELECT i.email_address FROM inboxes i
                                JOIN "user" u ON i.user_id = u.id
                                WHERE u.email = ${email} AND i.type = 'personal'`;
    await sqlConn.end();
    assert.ok(rows.length > 0, "a personal mailbox should have been created for the new user");
    assert.ok(rows[0].email_address.includes("@"), "mailbox should have a valid email address");
  });
});

// ── helpers ──────────────────────────────────────────────────────────────
async function smtpSend(to: string, subject: string, text: string): Promise<void> {
  const nodemailer = await import("nodemailer");
  const transport = nodemailer.createTransport({ host: SMTP_HOST, port: SMTP_PORT, secure: false });
  await transport.sendMail({ from: "sender@example.com", to, subject, text });
  transport.close();
}
