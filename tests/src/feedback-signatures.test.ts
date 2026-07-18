/**
 * Task #8 — signature/credential verification for the Postmark and Brevo
 * feedback receivers (previously token-only, so any holder of
 * FEEDBACK_INBOUND_TOKEN could forge bounces/complaints there).
 *
 * Postmark webhooks are NOT body-signed; the provider's own guidance is to
 * protect the receiver URL with HTTP Basic Auth. Brevo webhooks are verified
 * with an HMAC-SHA256 over the raw body against a shared secret.
 *
 * Cross-source import uses a computed specifier (same convention as
 * audit-fixes.test.ts) so tsc keeps it `any` and tsx runs the real .ts.
 */
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readSrc = (rel: string) => readFile(path.join(root, rel), "utf8");
const FEEDBACK_SPEC = path.join(root, "apps/api/src/routes/feedback.ts");

const basic = (user: string, pass: string) =>
  "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");

describe("task #8 Postmark receiver — HTTP Basic Auth (fail-closed when configured)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let verifyPostmarkBasicAuth: any;
  before(async () => {
    ({ verifyPostmarkBasicAuth } = await import(FEEDBACK_SPEC));
  });

  test("empty expected credential fails closed even with a well-formed header", () => {
    assert.equal(verifyPostmarkBasicAuth(basic("hook", "pw"), ""), false);
  });

  test("valid Basic credentials matching the shared secret pass", () => {
    assert.equal(verifyPostmarkBasicAuth(basic("hook", "s3cret"), "hook:s3cret"), true);
  });

  test("wrong password is rejected", () => {
    assert.equal(verifyPostmarkBasicAuth(basic("hook", "nope"), "hook:s3cret"), false);
  });

  test("missing / non-Basic header is rejected when a secret is configured", () => {
    assert.equal(verifyPostmarkBasicAuth(undefined, "hook:s3cret"), false);
    assert.equal(verifyPostmarkBasicAuth(null, "hook:s3cret"), false);
    assert.equal(verifyPostmarkBasicAuth("Bearer hook:s3cret", "hook:s3cret"), false);
    assert.equal(verifyPostmarkBasicAuth("", "hook:s3cret"), false);
  });

  test("garbage base64 does not throw, returns false", () => {
    assert.equal(verifyPostmarkBasicAuth("Basic !!!!not base64!!!!", "hook:s3cret"), false);
  });
});

describe("task #8 Brevo receiver — HMAC-SHA256 over raw body (fail-closed when configured)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let verifyBrevoSignature: any;
  before(async () => {
    ({ verifyBrevoSignature } = await import(FEEDBACK_SPEC));
  });

  const secret = "brevo-shared-secret";
  const body = JSON.stringify({ event: "hard_bounce", email: "x@example.com", messageId: "m1" });
  const goodSig = createHmac("sha256", secret).update(body).digest("hex");

  test("empty secret fails closed", () => {
    assert.equal(verifyBrevoSignature("", body, goodSig), false);
  });

  test("valid HMAC over the exact raw body passes", () => {
    assert.equal(verifyBrevoSignature(secret, body, goodSig), true);
  });

  test("tampered body invalidates the signature", () => {
    const tampered = body.replace("x@example.com", "attacker@evil.com");
    assert.equal(verifyBrevoSignature(secret, tampered, goodSig), false);
  });

  test("missing / short / wrong signature is rejected", () => {
    assert.equal(verifyBrevoSignature(secret, body, ""), false);
    assert.equal(verifyBrevoSignature(secret, body, "deadbeef"), false);
    assert.equal(verifyBrevoSignature(secret, body, goodSig.slice(0, -2) + "00"), false);
  });
});

describe("task #8 handlers are wired fail-closed with a token-only back-compat fallback", () => {
  test("postmark handler gates on POSTMARK_WEBHOOK_SECRET via Basic Auth", async () => {
    const src = await readSrc("apps/api/src/routes/feedback.ts");
    assert.match(src, /POSTMARK_WEBHOOK_SECRET/);
    assert.match(src, /verifyPostmarkBasicAuth/);
    // fall back to token-only when unset (back-compat) — must NOT hard-401 like resend
    assert.doesNotMatch(src, /POSTMARK_WEBHOOK_SECRET[\s\S]{0,120}signing secret not configured/);
  });

  test("brevo handler gates on BREVO_WEBHOOK_SECRET via HMAC over the raw body", async () => {
    const src = await readSrc("apps/api/src/routes/feedback.ts");
    assert.match(src, /BREVO_WEBHOOK_SECRET/);
    assert.match(src, /verifyBrevoSignature/);
  });

  test("startup warns that Postmark/Brevo are token-only when their secret is unset", async () => {
    const src = await readSrc("apps/api/src/routes/feedback.ts");
    assert.match(src, /token-only/i);
  });
});
