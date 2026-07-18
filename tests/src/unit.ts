import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  extractCleanText,
  normalizeSubject,
  snippet,
  generateDkimKeyPair,
  publicKeyForDns,
  embeddingsEnabled,
  spfIncludeForProvider,
  returnPathRecord,
  srs0Encode,
  srs0Parse,
  srs0Restore,
  srsIsBounce,
  parseDmarcReport,
  matchesEntry,
  entryType,
  verdictFromAuth,
  reduceScans,
  parseClamavReply,
  isPrivateIp,
  classifyByCentroid,
  cosineSimilarity,
  averageVectors,
} from "@myronai/core";
import { resolveScopes, hasScope, ROLE_PRESETS } from "@myronai/contracts";
import { generateApiKey, hashString, safeEqual } from "@myronai/config";
// Outbound provider fallback chain unit tests (self-registering via node:test).
import "./chain.test.js";
// Inbound scanner unit tests (DNSBL Phase 3, LLM Phase 5) — self-registering.
import "./dnsbl.test.js";
import "./llm.test.js";
// Attachment text-extraction decision (borrow #4) — self-registering.
import "./attachment-text.test.js";
// Cloudflare inbound adapter token auth (borrow #5) — self-registering.
import "./inbound-auth.test.js";
// Audit recommendations #1–#10 remediations — self-registering.
import "./audit-fixes.test.js";
// Approval-invariant regression (AUDIT_RECOMMENDATIONS_2 #1 residual) — self-registering.
import "./approval-invariant.test.js";
// Spam metric emission — self-registering.
import "./spam-metric.test.js";
// Feedback signature verification — self-registering.
import "./feedback-signatures.test.js";
// DKIM crypto (sign/verify) — self-registering.
import "./dkim-crypto.test.js";
// Remaining-fixes: ingest dedup + attachment unique, DMARC reap, WS org isolation, audit fail-closed.
import "./data-integrity.test.js";
import "./storage-lifecycle.test.js";
import "./ws-isolation.test.js";
import "./audit-failclosed.test.js";

/**
 * Unit tests for pure-logic modules. No infrastructure required; these run
 * anywhere via `node --test`.
 */

describe("mail utilities", () => {
  test("extractCleanText strips quoted replies", () => {
    const input = `Thanks for the update.

On Mon, Jan 1, 2025, John <john@example.com> wrote:
> Previous message here
> Continued`;
    const clean = extractCleanText(input);
    assert.equal(clean, "Thanks for the update.");
  });

  test("extractCleanText strips Original Message blocks", () => {
    const input = `My reply

----- Original Message -----
From: someone@example.com
Subject: old`;
    const clean = extractCleanText(input);
    assert.equal(clean, "My reply");
  });

  test("normalizeSubject strips Re:/Fwd: prefixes", () => {
    assert.equal(normalizeSubject("Re: Re: Hello"), "Hello");
    assert.equal(normalizeSubject("Fwd: Fw: Report"), "Report");
    assert.equal(normalizeSubject("Plain subject"), "Plain subject");
  });

  test("snippet truncates long text", () => {
    const long = "word ".repeat(50);
    const s = snippet(long.trim(), 20);
    assert.ok(s.length <= 21); // 20 + ellipsis
    assert.ok(s.endsWith("…"));
    assert.equal(snippet("short", 20), "short");
  });
});

describe("directional list matcher", () => {
  test("entryType detects email vs domain", () => {
    assert.equal(entryType("a@b.com"), "email");
    assert.equal(entryType("b.com"), "domain");
  });
  test("email entry matches exactly, case-insensitive", () => {
    assert.ok(matchesEntry("a@b.com", "email", "A@B.com"));
    assert.ok(!matchesEntry("a@b.com", "email", "a@c.com"));
  });
  test("domain entry matches the domain and its subdomains", () => {
    assert.ok(matchesEntry("b.com", "domain", "x@b.com"));
    assert.ok(matchesEntry("b.com", "domain", "x@mail.b.com"));
    assert.ok(!matchesEntry("b.com", "domain", "x@notb.com"));
    assert.ok(!matchesEntry("b.com", "domain", "x@b.com.evil.com"));
  });
});

describe("SSRF guard (isPrivateIp)", () => {
  test("flags loopback, private, link-local, and metadata addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "192.168.1.1",
      "172.16.0.1",
      "169.254.169.254",
      "::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1", // hex form of 127.0.0.1
      "0:0:0:0:0:ffff:10.0.0.1",
      "[::ffff:169.254.169.254]",
    ]) {
      assert.equal(isPrivateIp(ip), true, `${ip} should be private`);
    }
  });
  test("allows public addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      assert.equal(isPrivateIp(ip), false, `${ip} should be public`);
    }
  });

  test("does not treat hostnames starting with fc/fd/fe80 as private IPs", () => {
    // isPrivateIp is IP-only; hostnames must never match ULA prefixes.
    assert.equal(isPrivateIp("fcm.example.com"), false);
    assert.equal(isPrivateIp("fd-cdn.example.com"), false);
    assert.equal(isPrivateIp("fe80-edge.example.com"), false);
  });
});

describe("inbound verdict", () => {
  test("clean when auth is absent (dev loopback, result 'none')", () => {
    assert.equal(verdictFromAuth({ spf: "none" }, false), null);
    assert.equal(verdictFromAuth({}, false), null);
  });
  test("unauthenticated on explicit SPF/DKIM failure", () => {
    assert.equal(verdictFromAuth({ spf: "fail" }, false), "unauthenticated");
    assert.equal(verdictFromAuth({ dkim: "fail" }, false), "unauthenticated");
    assert.equal(verdictFromAuth({ spf: "softfail" }, false), "unauthenticated");
  });
  test("a pass on either mechanism clears the verdict", () => {
    assert.equal(verdictFromAuth({ spf: "fail", dkim: "pass" }, false), null);
    assert.equal(verdictFromAuth({ spf: "pass", dkim: "fail" }, false), null);
  });
  test("spam takes precedence", () => {
    assert.equal(verdictFromAuth({ spf: "pass" }, true), "spam");
  });
});

describe("scanner reduce", () => {
  test("no hits → clean", () => {
    assert.deepEqual(reduceScans([{ verdict: null, scanner: "rspamd" }]), {
      verdict: null,
      action: undefined,
      score: undefined,
      labels: [],
    });
    assert.equal(reduceScans([]).verdict, null);
  });
  test("virus wins over spam and forces reject; labels union", () => {
    const r = reduceScans([
      { verdict: "spam", action: "flag", score: 9, labels: ["BAYES_SPAM"], scanner: "rspamd" },
      { verdict: "virus", action: "reject", labels: ["Eicar-Test"], scanner: "clamav" },
    ]);
    assert.equal(r.verdict, "virus");
    assert.equal(r.action, "reject");
    assert.deepEqual(r.labels.sort(), ["BAYES_SPAM", "Eicar-Test"]);
  });
  test("highest-scoring spam hit wins", () => {
    const r = reduceScans([
      { verdict: "spam", score: 5, labels: ["A"], scanner: "x" },
      { verdict: "spam", score: 12, labels: ["B"], scanner: "y" },
    ]);
    assert.equal(r.verdict, "spam");
    assert.equal(r.score, 12);
  });
  test("clamd reply parsing: OK is clean, FOUND is a reject", () => {
    assert.deepEqual(parseClamavReply("stream: OK"), { verdict: null, scanner: "clamav" });
    const hit = parseClamavReply("stream: Eicar-Test-Signature FOUND");
    assert.equal(hit.verdict, "virus");
    assert.equal(hit.action, "reject");
    assert.deepEqual(hit.labels, ["Eicar-Test-Signature"]);
  });
});

describe("embedding centroid classifier", () => {
  // Synthetic 3-D vectors: spam clusters near [1,0,0], ham near [0,1,0].
  const spamCentroid = averageVectors([
    [1, 0.1, 0],
    [0.9, 0, 0.1],
    [1, 0, 0],
  ]);
  const hamCentroid = averageVectors([
    [0, 1, 0.1],
    [0.1, 0.9, 0],
    [0, 1, 0],
  ]);

  test("cosineSimilarity: aligned = 1, orthogonal = 0, zero = 0", () => {
    assert.ok(Math.abs(cosineSimilarity([1, 0, 0], [2, 0, 0]) - 1) < 1e-9);
    assert.equal(cosineSimilarity([1, 0, 0], [0, 1, 0]), 0);
    assert.equal(cosineSimilarity([0, 0, 0], [1, 1, 1]), 0);
  });

  test("spam-like vector scores positive (spam-leaning)", () => {
    const score = classifyByCentroid([1, 0.05, 0], spamCentroid, hamCentroid);
    assert.ok(score !== null && score > 0, `expected >0, got ${score}`);
  });

  test("ham-like vector scores negative (ham-leaning)", () => {
    const score = classifyByCentroid([0.05, 1, 0], spamCentroid, hamCentroid);
    assert.ok(score !== null && score < 0, `expected <0, got ${score}`);
  });

  test("missing centroid → null (cold start, no signal)", () => {
    assert.equal(classifyByCentroid([1, 0, 0], null, hamCentroid), null);
    assert.equal(classifyByCentroid([1, 0, 0], spamCentroid, null), null);
    assert.equal(classifyByCentroid([1, 0, 0], null, null), null);
  });

  test("averageVectors: empty → null, else elementwise mean", () => {
    assert.equal(averageVectors([]), null);
    assert.deepEqual(averageVectors([[2, 4], [4, 8]]), [3, 6]);
  });
});

describe("RBAC scopes", () => {
  test("resolveScopes expands role presets", () => {
    const scopes = resolveScopes(["reader"]);
    assert.ok(scopes.includes("messages:read"));
    assert.ok(scopes.includes("inbox:read"));
    assert.ok(!scopes.includes("messages:send"));
  });

  test("agent preset lacks messages:send (routes through approvals)", () => {
    const scopes = resolveScopes(["agent"]);
    assert.ok(!scopes.includes("messages:send"), "agent must not have direct send");
    assert.ok(scopes.includes("drafts:create"));
    assert.ok(scopes.includes("messages:reply"));
  });

  test("admin preset includes all scopes", () => {
    const scopes = resolveScopes(["admin"]);
    assert.ok(scopes.includes("messages:send"));
    assert.ok(scopes.includes("keys:manage"));
  });

  test("hasScope checks membership", () => {
    assert.ok(hasScope(["messages:read"], "messages:read"));
    assert.ok(!hasScope(["messages:read"], "messages:send"));
  });

  test("ROLE_PRESETS have distinct privileges", () => {
    assert.ok(ROLE_PRESETS.reader.length < ROLE_PRESETS.admin.length);
    assert.ok(ROLE_PRESETS.agent.length > ROLE_PRESETS.reader.length);
  });
});

describe("api key + crypto utilities", () => {
  test("generateApiKey produces prefixed key + hash", () => {
    const { key, prefix, hash } = generateApiKey();
    assert.ok(key.startsWith("myronai_live_"));
    assert.ok(prefix.includes("…"));
    assert.equal(hash.length, 64); // sha256 hex
    assert.notEqual(key, hash);
  });

  test("hashString is deterministic", () => {
    assert.equal(hashString("abc"), hashString("abc"));
    assert.notEqual(hashString("abc"), hashString("abd"));
  });

  test("safeEqual is constant-time", () => {
    assert.ok(safeEqual("secret", "secret"));
    assert.ok(!safeEqual("secret", "secre"));
    assert.ok(!safeEqual("secret", "secre1"));
  });
});

describe("DNS utilities", () => {
  test("generateDkimKeyPair produces valid RSA PEMs", () => {
    const { privateKey, publicKey } = generateDkimKeyPair();
    assert.ok(privateKey.includes("BEGIN PRIVATE KEY"));
    assert.ok(publicKey.includes("BEGIN PUBLIC KEY"));
  });

  test("publicKeyForDns strips PEM formatting", () => {
    const pem = "-----BEGIN PUBLIC KEY-----\nMIIBIjAN\n-----END PUBLIC KEY-----";
    const dns = publicKeyForDns(pem);
    assert.ok(!dns.includes("BEGIN"));
    assert.ok(!dns.includes("\n"));
  });
});

describe("embeddings", () => {
  test("embeddingsEnabled reflects OPENAI_API_KEY", () => {
    // Without key set in test env → should be false
    const had = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    assert.equal(embeddingsEnabled(), false);
    if (had) process.env.OPENAI_API_KEY = had;
  });
});

// ── ADMIN_GAPS workstream C: SPF include + Return-Path ──────────────────────
describe("SPF include per provider", () => {
  test("each provider resolves to a real include host", () => {
    assert.equal(spfIncludeForProvider("resend"), "_spf.resend.com");
    assert.equal(spfIncludeForProvider("ses"), "_spf.aws.amazon.com");
    assert.equal(spfIncludeForProvider("sendgrid"), "_spf.sendgrid.net");
    assert.equal(spfIncludeForProvider("mailgun"), "_spf.mailgun.org");
    assert.equal(spfIncludeForProvider("postmark"), "_spf.pmmail.com");
    assert.equal(spfIncludeForProvider("brevo"), "spf.sendinblue.com");
  });

  test("log/smtp/cloudflare fall back to a neutral placeholder", () => {
    const logSpf = spfIncludeForProvider("log");
    assert.equal(spfIncludeForProvider("unknown"), logSpf);
    assert.equal(spfIncludeForProvider(null), logSpf);
    assert.equal(spfIncludeForProvider(undefined), logSpf);
  });

  test("returnPathRecord returns provider-specific CNAME for managed providers", () => {
    const ses = returnPathRecord("ses", "bounce.example.com");
    assert.equal(ses.type, "CNAME");
    assert.equal(ses.host, "bounce.example.com");
    assert.ok(ses.value.includes("amazonaws.com"));

    const resend = returnPathRecord("resend", "bounce.example.com");
    assert.equal(resend.type, "CNAME");
    assert.ok(resend.value.includes("resend.com"));
  });

  test("returnPathRecord returns MX for unmanaged providers", () => {
    const log = returnPathRecord("log", "bounce.example.com");
    assert.equal(log.type, "MX");
  });
});

// ── ADMIN_GAPS workstream C: SRS (Sender Rewriting Scheme) ──────────────────
describe("SRS", () => {
  const SECRET = "test-secret-stable";
  const BOUNCER = "srs.example.com";

  test("srs0Encode produces an address on the bouncer domain", () => {
    const rewritten = srs0Encode("alice@orig.com", BOUNCER, SECRET);
    assert.ok(rewritten.endsWith("@" + BOUNCER), `${rewritten} should be on bouncer domain`);
    assert.ok(rewritten.toLowerCase().startsWith("srs0="), `${rewritten} should start with srs0=`);
  });

  test("srs0Encode + srs0Parse round-trips the original address", () => {
    const original = "alice@orig.com";
    const rewritten = srs0Encode(original, BOUNCER, SECRET);
    const parsed = srs0Parse(rewritten, SECRET);
    assert.ok(parsed, "should parse a valid SRS0 address");
    assert.equal(srs0Restore(parsed!), original);
  });

  test("srs0Parse rejects tampered hashes", () => {
    const rewritten = srs0Encode("alice@orig.com", BOUNCER, SECRET);
    // Corrupt the hash
    const tampered = "srs0=deadbeef" + rewritten.slice(14);
    assert.equal(srs0Parse(tampered, SECRET), null);
  });

  test("srs0Parse rejects wrong secret", () => {
    const rewritten = srs0Encode("alice@orig.com", BOUNCER, SECRET);
    assert.equal(srs0Parse(rewritten, "different-secret"), null);
  });

  test("srsIsBounce detects SRS addresses", () => {
    const rewritten = srs0Encode("alice@orig.com", BOUNCER, SECRET);
    assert.equal(srsIsBounce(rewritten, BOUNCER), true);
    assert.equal(srsIsBounce(rewritten), true);
    assert.equal(srsIsBounce("alice@orig.com"), false);
    // Wrong bouncer domain
    assert.equal(srsIsBounce(rewritten, "other.example.com"), false);
  });

  test("srs0Parse returns null for non-SRS addresses", () => {
    assert.equal(srs0Parse("alice@orig.com", SECRET), null);
    assert.equal(srs0Parse("not-an-address", SECRET), null);
  });
});

// ── ADMIN_GAPS workstream C: DMARC report parsing ───────────────────────────
describe("DMARC report parsing", () => {
  const SAMPLE_XML = `<?xml version="1.0"?>
<feedback>
  <version>1.0</version>
  <report_metadata>
    <org_name>google.com</org_name>
    <email>noreply-dmarc-support@google.com</email>
    <extra_contact_info>https://support.google.com/a/answer/2466580</extra_contact_info>
    <report_id>1234567890</report_id>
    <date_range><begin>1700000000</begin><end>1700086400</end></date_range>
  </report_metadata>
  <policy_published>
    <domain>example.com</domain>
    <adkim>r</adkim>
    <aspf>r</aspf>
    <p>quarantine</p>
    <sp>none</sp>
    <pct>100</pct>
    <fo>0</fo>
  </policy_published>
  <record>
    <row>
      <source_ip>192.0.2.1</source_ip>
      <count>5</count>
      <policy_evaluated>
        <disposition>none</disposition>
        <dkim>pass</dkim>
        <spf>pass</spf>
      </policy_evaluated>
    </row>
  </record>
  <record>
    <row>
      <source_ip>198.51.100.5</source_ip>
      <count>2</count>
      <policy_evaluated>
        <disposition>quarantine</disposition>
        <dkim>fail</dkim>
        <spf>fail</spf>
      </policy_evaluated>
    </row>
  </record>
</feedback>`;

  test("parses a well-formed aggregate report", () => {
    const report = parseDmarcReport(SAMPLE_XML);
    assert.ok(report, "should parse valid report");
    assert.equal(report!.reporting_org, "google.com");
    assert.equal(report!.report_id, "1234567890");
    assert.equal(report!.records.length, 2);
    assert.equal(report!.total_messages, 7);
    assert.equal(report!.passed_spf, 1);
    assert.equal(report!.passed_dkim, 1);
    assert.equal(report!.failed, 2); // the 2 quarantined messages
    assert.equal(report!.records[0]!.source_ip, "192.0.2.1");
    assert.equal(report!.records[1]!.policy_evaluated.disposition, "quarantine");
  });

  test("returns null for non-DMARC content", () => {
    assert.equal(parseDmarcReport("not xml at all"), null);
    assert.equal(parseDmarcReport("<html><body>not a report</body></html>"), null);
    assert.equal(parseDmarcReport(""), null);
  });

  test("begin/end dates are parsed from unix seconds", () => {
    const report = parseDmarcReport(SAMPLE_XML);
    assert.ok(report);
    assert.equal(report!.begin_date.getTime(), 1700000000_000);
    assert.equal(report!.end_date.getTime(), 1700086400_000);
  });

  test("policy_published is captured", () => {
    const report = parseDmarcReport(SAMPLE_XML);
    assert.ok(report);
    assert.equal(report!.policy_published.domain, "example.com");
    assert.equal(report!.policy_published.p, "quarantine");
    assert.equal(report!.policy_published.pct, "100");
  });
});
