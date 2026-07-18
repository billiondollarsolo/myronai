/**
 * Unit tests covering AUDIT_RECOMMENDATIONS.md remediations (#1–#10).
 * Pure / structural checks + real shipped function entry points (no reimplementation).
 *
 * Cross-package imports use computed specifiers so tsc rootDir is not violated
 * (same convention as chain.test.ts / llm.test.ts).
 */
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { isPrivateIp, assertPublicUrl } from "@myronai/core";
import {
  CreateWebhookSchema as CWS,
  PatchWebhookSchema as PWS,
  SendMessageSchema as SMS,
  ForwardMessageSchema as FMS,
  publicUrlSchema as PUS,
} from "@myronai/contracts";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readSrc = (rel: string) => readFile(path.join(root, rel), "utf8");

// Computed specifiers — tsc cannot resolve these into rootDir.
const POLICY_SPEC = path.join(root, "apps/api/src/lib/policy.ts");
const AUTH_SPEC = path.join(root, "apps/api/src/lib/auth.ts");
const ERRORS_SPEC = path.join(root, "apps/api/src/lib/errors.ts");
const HTTP_SPEC = path.join(root, "apps/api/src/lib/http.ts");
const HEALTH_SPEC = path.join(root, "apps/api/src/routes/health.ts");
const VERDICT_SPEC = path.join(root, "apps/worker/src/lib/verdict.ts");

describe("audit #1 SSRF — assertPublicUrl + publicUrlSchema", () => {
  test("isPrivateIp flags cloud metadata and loopback", () => {
    assert.equal(isPrivateIp("169.254.169.254"), true);
    assert.equal(isPrivateIp("127.0.0.1"), true);
    assert.equal(isPrivateIp("10.0.0.1"), true);
    assert.equal(isPrivateIp("192.168.1.1"), true);
    assert.equal(isPrivateIp("8.8.8.8"), false);
  });

  test("assertPublicUrl rejects private IP literals and localhost", async () => {
    await assert.rejects(() => assertPublicUrl("http://169.254.169.254/latest/meta-data/"), /private/i);
    await assert.rejects(() => assertPublicUrl("http://127.0.0.1:6379/"), /private/i);
    await assert.rejects(() => assertPublicUrl("http://localhost:8080/hook"), /private/i);
    await assert.rejects(() => assertPublicUrl("ftp://example.com/x"), /http/i);
  });

  test("publicUrlSchema rejects private webhook URLs at write time", () => {
    assert.equal(PUS.safeParse("http://169.254.169.254/").success, false);
    assert.equal(PUS.safeParse("http://localhost:6379").success, false);
    assert.equal(PUS.safeParse("http://10.0.0.5/hook").success, false);
    assert.equal(PUS.safeParse("https://hooks.example.com/a").success, true);
  });

  test("CreateWebhookSchema / PatchWebhookSchema use publicUrlSchema", () => {
    const bad = CWS.safeParse({ url: "http://127.0.0.1/x", events: ["message.received"] });
    assert.equal(bad.success, false);
    const ok = CWS.safeParse({ url: "https://example.com/hook", events: ["message.received"] });
    assert.equal(ok.success, true);
    const patchBad = PWS.safeParse({ url: "http://192.168.0.1/x" });
    assert.equal(patchBad.success, false);
  });
});

describe("audit #2 policy evaluation", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let decideFromPolicies: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let canApproveFor: any;

  before(async () => {
    ({ decideFromPolicies } = await import(POLICY_SPEC));
    ({ canApproveFor } = await import(AUTH_SPEC));
  });

  const baseCtx = {
    inbox_id: "inb_1",
    org_id: "org_1",
    action_type: "send" as const,
    recipients: ["alice@external.com"],
    subject: "Hello",
    has_attachment: false,
    message_size: 100,
    internal_domains: ["example.com"],
  };

  test("org deny fires when earlier agent policy has no matching rule", () => {
    const agentPolicy = {
      id: "pol_agent",
      rules: [
        {
          conditions: [{ field: "recipient_domain", op: "eq", value: "never-match.example" }],
          effect: "allow" as const,
        },
      ],
      default_effect: "allow" as const,
    };
    const orgPolicy = {
      id: "pol_org",
      rules: [
        {
          conditions: [{ field: "recipient_is_external", op: "eq", value: true }],
          effect: "deny" as const,
          reason: "external blocked",
        },
      ],
      default_effect: "require_approval" as const,
    };
    const d = decideFromPolicies([agentPolicy, orgPolicy], baseCtx);
    assert.equal(d.effect, "deny");
    assert.equal(d.matched_policy_id, "pol_org");
  });

  test("BCC-only external recipient triggers require_approval via recipient_is_external", () => {
    const policy = {
      id: "pol_bcc",
      rules: [
        {
          conditions: [{ field: "recipient_is_external" }],
          effect: "require_approval" as const,
          reason: "external",
        },
      ],
      default_effect: "allow" as const,
    };
    const d = decideFromPolicies([policy], {
      ...baseCtx,
      recipients: ["secret@external.com"],
    });
    assert.equal(d.effect, "require_approval");
  });

  test("malformed subject_matches returns non-match (no throw)", () => {
    const policy = {
      id: "pol_re",
      rules: [
        {
          conditions: [{ field: "subject_matches", value: "(unclosed" }],
          effect: "deny" as const,
        },
      ],
      default_effect: "allow" as const,
    };
    const d = decideFromPolicies([policy], baseCtx);
    assert.equal(d.effect, "allow");
  });

  test("canApproveFor: viewer false, approver true, admin true", () => {
    const viewer = {
      type: "user",
      id: "u1",
      org_id: "o1",
      scopes: [],
      inbox_ids: null,
      user_role: "member",
      agent_roles: [{ agent_id: "ag1", role: "viewer" }],
    };
    const approver = {
      ...viewer,
      agent_roles: [{ agent_id: "ag1", role: "approver" }],
    };
    const admin = { ...viewer, user_role: "admin", agent_roles: [] };
    assert.equal(canApproveFor(viewer, "ag1"), false);
    assert.equal(canApproveFor(approver, "ag1"), true);
    assert.equal(canApproveFor(admin, "ag1"), true);
    assert.equal(canApproveFor(viewer, null), false);
  });
});

describe("audit #5 rate limit minute bucketing + Retry-After", () => {
  test("rateLimitBucket is minute-granular (not per-second)", async () => {
    const { rateLimitBucket, checkRateLimit } = await import(AUTH_SPEC);
    const t0 = 1_700_000_040_000;
    assert.equal(t0 % 60_000, 0);
    const a = rateLimitBucket("k", t0);
    const b = rateLimitBucket("k", t0 + 1_000);
    const c = rateLimitBucket("k", t0 + 59_000);
    const d = rateLimitBucket("k", t0 + 60_000);
    assert.equal(a.windowKey, b.windowKey, "same minute → same bucket");
    assert.equal(a.windowKey, c.windowKey);
    assert.notEqual(a.windowKey, d.windowKey, "next minute → new bucket");
    assert.match(a.windowKey, /^ratelimit:k:\d+$/);
    assert.equal(a.minuteBucket, Math.floor(t0 / 60_000));
    assert.notEqual(a.minuteBucket, Math.floor(t0 / 1000));

    const store = new Map<string, number>();
    const fakeRedis = {
      async incr(k: string) {
        const n = (store.get(k) ?? 0) + 1;
        store.set(k, n);
        return n;
      },
      async expire() {
        return 1;
      },
    };
    for (let i = 0; i < 5; i++) {
      const r = await checkRateLimit("test-key-audit", 5, t0, fakeRedis);
      assert.equal(r.allowed, true);
    }
    const r6 = await checkRateLimit("test-key-audit", 5, t0 + 500, fakeRedis);
    assert.equal(r6.allowed, false, "6th call within the minute must be limited");
    assert.ok(r6.retryAfterSeconds >= 1 && r6.retryAfterSeconds <= 60);
    assert.equal(store.size, 1, "single minute key reused across sub-second calls");
  });

  test("errorHandler sets Retry-After on 429", async () => {
    const { Errors, errorHandler } = await import(ERRORS_SPEC);
    const headers = new Map<string, string>();
    const c = {
      json(_body: unknown, _status: number) {
        return {
          headers: {
            set(k: string, v: string) {
              headers.set(k.toLowerCase(), v);
            },
          },
        };
      },
    };
    const err = Errors.rateLimited("slow down", { retryAfter: 42 });
    errorHandler(err, c);
    assert.equal(headers.get("retry-after"), "42");
  });
});

describe("audit #9 schema caps + parsePagination", () => {
  test("SendMessageSchema rejects oversized recipient/attachment lists", () => {
    const tooMany = Array.from({ length: 101 }, (_, i) => `u${i}@example.com`);
    assert.equal(SMS.safeParse({ to: tooMany, subject: "x" }).success, false);
    const tooManyAtt = {
      to: ["a@example.com"],
      subject: "x",
      attachments: Array.from({ length: 21 }, () => ({
        filename: "a.txt",
        content_type: "text/plain",
        data: "YQ==",
      })),
    };
    assert.equal(SMS.safeParse(tooManyAtt).success, false);
    assert.equal(
      FMS.safeParse({
        to: ["a@example.com"],
        attachments: Array.from({ length: 21 }, () => ({
          filename: "a.txt",
          content_type: "text/plain",
          data: "YQ==",
        })),
      }).success,
      false,
    );
  });

  test("parsePagination clamps limit and never returns NaN", async () => {
    const { parsePagination } = await import(HTTP_SPEC);
    const mk = (q: Record<string, string>) =>
      ({
        req: { query: (k: string) => q[k] },
      });
    assert.deepEqual(parsePagination(mk({ limit: "1000000", offset: "-5" }), { maxLimit: 100 }), {
      limit: 100,
      offset: 0,
    });
    assert.deepEqual(parsePagination(mk({ limit: "abc", offset: "xyz" }), { defLimit: 50, maxLimit: 100 }), {
      limit: 50,
      offset: 0,
    });
    assert.deepEqual(parsePagination(mk({ limit: "10", offset: "3" }), { maxLimit: 100 }), {
      limit: 10,
      offset: 3,
    });
  });
});

describe("audit #6 idempotency scoping", () => {
  const IDEMP_SPEC = path.join(root, "apps/api/src/lib/idempotency.ts");

  test("evaluateIdempotentRecord: same key different bodies → conflict (real helper)", async () => {
    const {
      encodeRequestPath,
      evaluateIdempotentRecord,
      bodyHash,
      beginIdempotent,
    } = await import(IDEMP_SPEC);

    const scopeA = { method: "POST", path: "/v1/messages", body: { to: ["a@x.com"], subject: "one" } };
    const scopeB = { method: "POST", path: "/v1/messages", body: { to: ["b@x.com"], subject: "two" } };
    assert.notEqual(bodyHash(scopeA.body), bodyHash(scopeB.body));

    // Simulate a completed first request with body A stored under the client key.
    const storedRow = {
      request_path: encodeRequestPath(scopeA),
      response_status: 201,
      response_body: { id: "msg_1" },
    };
    // Replay same body → success
    const replay = evaluateIdempotentRecord(storedRow, scopeA);
    assert.deepEqual(replay, { status: 201, body: { id: "msg_1" } });

    // Different body under same key → conflict (409), never silent drop
    const conflict = evaluateIdempotentRecord(storedRow, scopeB);
    assert.equal(conflict, "conflict");

    // Pending reservation (status 0) → conflict (in-flight)
    const pending = evaluateIdempotentRecord(
      { request_path: encodeRequestPath(scopeA), response_status: 0, response_body: {} },
      scopeA,
    );
    assert.equal(pending, "conflict");

    // No row → null (caller should reserve + execute)
    assert.equal(evaluateIdempotentRecord(null, scopeA), null);

    // beginIdempotent is the real gate used by routes (exported entry point)
    assert.equal(typeof beginIdempotent, "function");
  });

  test("routes call beginIdempotent (reserve-then-execute wired)", async () => {
    const messages = await readSrc("apps/api/src/routes/messages.ts");
    assert.match(messages, /beginIdempotent/);
    assert.doesNotMatch(messages, /lookupIdempotent\(/);
    const keys = await readSrc("apps/api/src/routes/keys.ts");
    assert.match(keys, /beginIdempotent/);
    const idemp = await readSrc("apps/api/src/lib/idempotency.ts");
    assert.match(idemp, /export async function reserveIdempotent/);
    assert.match(idemp, /export async function beginIdempotent/);
  });
});

describe("audit #10 spam/virus safety", () => {
  test("onScannerFailure fail-closed rejects for clamav; fail-open returns null", async () => {
    const { onScannerFailure } = await import(VERDICT_SPEC);
    const closed = onScannerFailure("clamav", true);
    assert.equal(closed.action, "reject");
    assert.equal(closed.verdict, "virus");
    assert.ok(closed.labels?.includes("scanner_failure_fail_closed"));

    const open = onScannerFailure("clamav", false);
    assert.equal(open.verdict, null);
    assert.equal(open.action, undefined);

    const emb = onScannerFailure("embedding", true);
    assert.equal(emb.verdict, null);
  });

  test("spam class trains only on human feedback (no self-train on flag labels)", async () => {
    const src = await readSrc("apps/worker/src/lib/scanners/embedding.ts");
    // Residual fix: do not train spam baseline on auto verdict / spam labels.
    assert.match(src, /WHEN \$\{hf\} = 'spam' THEN true ELSE false/);
    assert.doesNotMatch(src, /m\.verdict = 'spam' OR t\.labels/);
    assert.match(src, /export async function fetchClassVectors/);
  });

  test("llm classifyCapped only increments after success (structural)", async () => {
    const src = await readSrc("apps/worker/src/lib/scanners/llm.ts");
    assert.match(src, /getRateLimitRedis/);
    assert.match(src, /if \(!verdict\) return null/);
    assert.match(src, /redis\.incr\(redisKey\)/);
  });
});

describe("audit #7 readiness probes", () => {
  test("probeDb / probeRedis return false for injected failures", async () => {
    const { probeDb, probeRedis } = await import(HEALTH_SPEC);
    assert.equal(
      await probeDb(async () => {
        throw new Error("db down");
      }),
      false,
    );
    assert.equal(
      await probeRedis(async () => {
        throw new Error("redis down");
      }),
      false,
    );
    assert.equal(await probeRedis(async () => "PONG"), true);
    assert.equal(await probeDb(async () => undefined), true);
  });
});

describe("audit #8 feedback attribution + auth", () => {
  const FEEDBACK_ROUTE_SPEC = path.join(root, "apps/api/src/routes/feedback.ts");

  test("verifyInboundToken fail-closed: missing/wrong → false; match → true", async () => {
    const { verifyInboundToken } = await import(FEEDBACK_ROUTE_SPEC);
    assert.equal(verifyInboundToken("anything", ""), false, "empty expected fails closed");
    assert.equal(verifyInboundToken(undefined, "secret"), false);
    assert.equal(verifyInboundToken(null, "secret"), false);
    assert.equal(verifyInboundToken("wrong", "secret"), false);
    assert.equal(verifyInboundToken("secret", "secret"), true);
    assert.equal(verifyInboundToken("secre", "secret"), false, "length mismatch");
  });

  test("sigVerifySendgrid is ESM-safe (no require) and rejects bad inputs", async () => {
    const src = await readSrc("apps/api/src/routes/feedback.ts");
    assert.doesNotMatch(src, /require\(["']node:crypto["']\)/);
    assert.match(src, /from "node:crypto"/);
    const { sigVerifySendgrid } = await import(FEEDBACK_ROUTE_SPEC);
    // Invalid PEM / sig must return false, not throw
    assert.equal(sigVerifySendgrid("not-a-key", "ts", "body", "AAAA"), false);
  });

  test("matchOutboundByProviderId attributes bounce to correct org (two-org)", async () => {
    const { matchOutboundByProviderId } = await import("@myronai/core");
    const org1 = {
      id: "msg_org1",
      org_id: "org_1",
      inbox_id: "inb_1",
      provider_message_id: "prov_aaa",
      headers: { "x-myronai-provider-id": "prov_aaa" },
    };
    const org2 = {
      id: "msg_org2",
      org_id: "org_2",
      inbox_id: "inb_2",
      provider_message_id: "prov_abc",
      headers: { "x-myronai-provider-id": "prov_abc" },
    };
    // Bounce for org2's provider id must not land on org1
    const hit = matchOutboundByProviderId([org1, org2], "prov_abc");
    assert.ok(hit);
    assert.equal(hit!.org_id, "org_2");
    assert.equal(hit!.id, "msg_org2");

    // Header-only fallback (pre-column rows)
    const headerOnly = {
      id: "msg_h",
      org_id: "org_2",
      inbox_id: "inb_2",
      provider_message_id: null,
      headers: { "x-myronai-provider-id": "prov_header" },
    };
    const hitH = matchOutboundByProviderId([org1, headerOnly], "prov_header");
    assert.equal(hitH?.org_id, "org_2");

    assert.equal(matchOutboundByProviderId([org1, org2], "unknown"), null);
  });

  test("route never calls resolveOrgByDomain empty string; uses provider attribution", async () => {
    const route = await readSrc("apps/api/src/routes/feedback.ts");
    assert.doesNotMatch(route, /await resolveOrgByDomain\(""\)/);
    assert.match(route, /verifySnsSignature/);
    assert.match(route, /x-inbound-token/);
    const core = await readSrc("packages/core/src/feedback.ts");
    assert.match(core, /matchOutboundByProviderId/);
  });
});

describe("audit #1 webhooks worker (structural)", () => {
  test("worker uses assertPublicUrl, no manual re-enqueue, stable event_id", async () => {
    const src = await readSrc("apps/worker/src/workers/webhooks.ts");
    assert.match(src, /assertPublicUrl/);
    assert.match(src, /redirect:\s*"error"/);
    assert.match(src, /event_id/);
    assert.doesNotMatch(src, /attemptsMade < 5/);
    assert.match(src, /http_\$\{res\.status\}/);
  });

  test("queue webhooks default attempts is 5", async () => {
    const src = await readSrc("packages/queue/src/index.ts");
    assert.match(src, /webhooks:\s*\{\s*attempts:\s*5/);
    assert.match(src, /getRateLimitRedis/);
  });
});

describe("audit #3/#4 structural authz", () => {
  test("keys routes requireRole owner/admin on writes", async () => {
    const src = await readSrc("apps/api/src/routes/keys.ts");
    assert.ok((src.match(/requireRole\("owner", "admin"\)/g) ?? []).length >= 4);
  });

  test("attachment download constrains to thread msgIds", async () => {
    const src = await readSrc("apps/api/src/routes/messages.ts");
    assert.match(src, /threads\/:tid\/attachments\/:aid\/download[\s\S]*?inArray\(schema\.attachments\.message_id, msgIds\)/);
    assert.match(src, /recipients: \[\.\.\.body\.to, \.\.\.\(body\.cc \?\? \[\]\), \.\.\.\(body\.bcc \?\? \[\]\)\]/);
  });

  test("drafts list calls loadInbox; groups member checks org", async () => {
    const approvals = await readSrc("apps/api/src/routes/approvals.ts");
    assert.match(approvals, /inboxes\/:id\/drafts[\s\S]*?await loadInbox\(inboxId, p\)/);
    assert.match(approvals, /canApproveFor/);
    const groups = await readSrc("apps/api/src/routes/groups.ts");
    assert.match(groups, /mail_groups\.org_id, p\.org_id/);
  });

  test("metrics uses unconditional effectiveInboxIds", async () => {
    const src = await readSrc("apps/api/src/routes/metrics.ts");
    assert.match(src, /const scopeIds = await effectiveInboxIds\(p\)/);
    assert.doesNotMatch(src, /p\.pod_id != null \? await effectiveInboxIds/);
  });
});

describe("audit migrations present", () => {
  test("0016 FTS index and 0017 provider_message_id + ingest dedup exist", async () => {
    const m16 = await readSrc("packages/db/drizzle/0016_attachment_fts_index.sql");
    assert.match(m16, /idx_attachments_fts/);
    const m17 = await readSrc("packages/db/drizzle/0017_ingest_dedup_and_provider_id.sql");
    assert.match(m17, /provider_message_id/);
    assert.match(m17, /idx_messages_ingest_dedup/);
  });

  test("helm readiness points at /readyz", async () => {
    const src = await readSrc("charts/myronai/values.yaml");
    assert.match(src, /readinessProbe:[\s\S]*?path: \/readyz/);
  });

  test("bodyLimit mounted in api index", async () => {
    const src = await readSrc("apps/api/src/index.ts");
    assert.match(src, /bodyLimit/);
    assert.match(src, /30 \* 1024 \* 1024/);
  });
});

// ── Pass-1 residuals + Pass-2 top-10 (behavioral / pure-function tests) ─────

describe("pass-1 residual: publicUrlSchema IPv6 hostnames", () => {
  test("accepts public hostnames that start with fc/fd/fe80 prefixes", () => {
    assert.equal(PUS.safeParse("https://fcm.example.com/hook").success, true);
    assert.equal(PUS.safeParse("https://fd-cdn.example.com/x").success, true);
    assert.equal(PUS.safeParse("https://fe80-edge.example.com/h").success, true);
  });

  test("still rejects IPv6 ULA / link-local / loopback literals", () => {
    assert.equal(PUS.safeParse("http://[::1]/hook").success, false);
    assert.equal(PUS.safeParse("http://[fc00::1]/h").success, false);
    assert.equal(PUS.safeParse("http://[fd12::ab]/h").success, false);
    assert.equal(PUS.safeParse("http://[fe80::1]/h").success, false);
  });

  test("rejects IPv4-mapped private literals (::ffff: dotted + hex + expanded)", () => {
    assert.equal(PUS.safeParse("http://[::ffff:127.0.0.1]/").success, false);
    assert.equal(PUS.safeParse("http://[::ffff:169.254.169.254]/").success, false);
    assert.equal(PUS.safeParse("http://[::ffff:10.0.0.1]/").success, false);
    // Hex form of 127.0.0.1 / 169.254.169.254 / 10.0.0.1
    assert.equal(PUS.safeParse("http://[::ffff:7f00:1]/").success, false);
    assert.equal(PUS.safeParse("http://[::ffff:a9fe:a9fe]/").success, false);
    assert.equal(PUS.safeParse("http://[::ffff:0a00:1]/").success, false);
    // Expanded form
    assert.equal(PUS.safeParse("http://[0:0:0:0:0:ffff:127.0.0.1]/").success, false);
    // Public mapped still OK
    assert.equal(PUS.safeParse("http://[::ffff:8.8.8.8]/").success, true);
  });

  test("isPrivateIp rejects IPv4-mapped private forms (delivery path)", () => {
    assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
    assert.equal(isPrivateIp("::ffff:7f00:1"), true);
    assert.equal(isPrivateIp("0:0:0:0:0:ffff:10.0.0.1"), true);
    assert.equal(isPrivateIp("[::ffff:169.254.169.254]"), true);
    assert.equal(isPrivateIp("::ffff:8.8.8.8"), false);
    assert.equal(isPrivateIp("8.8.8.8"), false);
  });
});

describe("pass-1 residual: feedback token + bounce_type casing", () => {
  test("requireToken source drops query token; SNS v2 algo present", async () => {
    const src = await readSrc("apps/api/src/routes/feedback.ts");
    assert.doesNotMatch(src, /c\.req\.query\("token"\)/);
    assert.match(src, /x-inbound-token/);
    assert.match(src, /RSA-SHA256/);
    assert.match(src, /SignatureVersion/);
  });

  test("classifyFeedbackReason (shipped) maps SES Transient → soft_bounce", async () => {
    const FEEDBACK_SPEC = path.join(root, "apps/api/src/routes/feedback.ts");
    const { classifyFeedbackReason } = await import(FEEDBACK_SPEC);
    assert.equal(classifyFeedbackReason("/internal/feedback/ses", "Bounce", "Transient"), "soft_bounce");
    assert.equal(classifyFeedbackReason("/internal/feedback/ses", "Bounce", "transient"), "soft_bounce");
    assert.equal(classifyFeedbackReason("/internal/feedback/ses", "Bounce", "Permanent"), "hard_bounce");
    assert.equal(classifyFeedbackReason("/internal/feedback/ses", "Bounce", undefined), "hard_bounce");
    assert.equal(classifyFeedbackReason("/internal/feedback/resend", "email.complained", null), "complaint");
  });
});

describe("pass-1 residual: spam baseline no self-train", () => {
  test("embedding baseline uses only human feedback for spam class", async () => {
    const src = await readSrc("apps/worker/src/lib/scanners/embedding.ts");
    assert.match(src, /hf.*= 'spam'/);
    assert.doesNotMatch(src, /m\.verdict = 'spam' OR t\.labels/);
    assert.doesNotMatch(src, /baselineSpam = sql`COALESCE/);
  });
});

describe("pass-1 residual: outbound crash re-send latch", () => {
  test("shouldDedupeOutbound + accept-then-crash-then-retry is single send (shipped)", async () => {
    const IDEM_SPEC = path.join(root, "apps/worker/src/workers/outbound-idempotency.ts");
    const {
      shouldDedupeOutbound,
      providerIdempotencyKey,
      providerApiHeaders,
      persistProviderAcceptThenSent,
      runOutboundWithCrashWindow,
    } = await import(IDEM_SPEC);

    assert.equal(shouldDedupeOutbound({ id: "m1", status: "queued" }), false);
    assert.equal(shouldDedupeOutbound({ id: "m1", status: "sent" }), true);
    assert.equal(
      shouldDedupeOutbound({
        id: "m1",
        status: "queued",
        provider_message_id: "prov_abc",
      }),
      true,
    );
    assert.equal(
      shouldDedupeOutbound({
        id: "m1",
        status: "queued",
        headers: { "x-myronai-provider-id": "prov_xyz" },
      }),
      true,
    );
    // failed + provider id must still dedupe (false failure after accept).
    assert.equal(
      shouldDedupeOutbound({ id: "m1", status: "failed", provider_message_id: "prov_ok" }),
      true,
    );

    const key = providerIdempotencyKey("msg_test_123");
    assert.equal(key, "msg_test_123");
    const apiHdrs = providerApiHeaders(key);
    assert.equal(apiHdrs["Idempotency-Key"], "msg_test_123");

    // Two-phase persist: phase-1 writes provider id without status=sent.
    const writes: Record<string, unknown>[] = [];
    await persistProviderAcceptThenSent({
      messageId: "msg_1",
      provider: "resend",
      providerMessageId: "re_abc",
      messageIdHeader: null,
      baseHeaders: {},
      update: async (fields: Record<string, unknown>) => {
        writes.push({ ...fields });
      },
    });
    assert.ok(writes.length >= 2, "expect phase-1 then phase-2");
    assert.equal(writes[0]!.provider_message_id, "re_abc");
    assert.notEqual(writes[0]!.status, "sent");
    assert.equal(writes[1]!.status, "sent");

    // Behavioral crash window: first attempt crashes after phase-1; retry de-dupes.
    let sendCalls = 0;
    const store: {
      id: string;
      status: string;
      provider_message_id?: string | null;
      headers?: Record<string, string> | null;
    } = { id: "msg_crash", status: "queued", headers: {} };

    await assert.rejects(
      () =>
        runOutboundWithCrashWindow({
          msg: store,
          send: async (idem: string) => {
            sendCalls++;
            assert.equal(idem, "msg_crash");
            return { provider: "resend", providerMessageId: "re_once" };
          },
          persist: (fields: Partial<typeof store> & { headers?: Record<string, string> }) => {
            Object.assign(store, fields);
            if (fields.headers) store.headers = { ...store.headers, ...fields.headers };
          },
          crashAfterPhase1: true,
        }),
      /simulated crash/,
    );
    assert.equal(sendCalls, 1);
    assert.equal(store.provider_message_id, "re_once");
    assert.notEqual(store.status, "sent");

    // Retry after crash — must not send again.
    const retry = await runOutboundWithCrashWindow({
      msg: store,
      send: async () => {
        sendCalls++;
        return { provider: "resend", providerMessageId: "re_twice" };
      },
      persist: (fields: Partial<typeof store>) => {
        Object.assign(store, fields);
      },
    });
    assert.equal(retry.deduped, true);
    assert.equal(sendCalls, 1, "provider must be called exactly once across crash+retry");
    assert.equal(store.status, "sent");
  });

  test("Resend provider sends HTTP Idempotency-Key (not only MIME header)", async () => {
    const RESEND_SPEC = path.join(root, "apps/worker/src/providers/resend.ts");
    // Capture fetch headers without network.
    const seen: { headers?: Record<string, string> } = {};
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
      seen.headers = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ id: "re_test" }), { status: 200 });
    }) as typeof fetch;
    try {
      const { ResendProvider } = await import(RESEND_SPEC);
      const p = new ResendProvider("re_test_key");
      await p.send({
        from: "a@ex.com",
        to: ["b@ex.com"],
        subject: "hi",
        text: "x",
        idempotencyKey: "msg_idem_1",
      });
      assert.equal(seen.headers?.["Idempotency-Key"], "msg_idem_1");
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("pass-1 residual: webhook redeliver targets one webhook", () => {
  test("buildRedeliverJob (shipped) sets webhook_id and unwraps payload", async () => {
    const WH_SPEC = path.join(root, "apps/api/src/routes/webhooks.ts");
    const { buildRedeliverJob } = await import(WH_SPEC);
    const job = buildRedeliverJob({
      orgId: "org_1",
      webhookId: "wh_abc",
      deliveryId: "whd_1",
      event: "message.received",
      payload: {
        type: "message.received",
        event_id: "evt_stable",
        data: { message_id: "msg_1" },
      },
    });
    assert.equal(job.webhook_id, "wh_abc");
    assert.equal(job.event_id, "evt_stable");
    assert.equal(job.manual_delivery_id, "whd_1");
    assert.deepEqual(job.payload, { message_id: "msg_1" });
    // Must NOT look like a fan-out job (no webhook_id would re-fan).
    assert.ok(job.webhook_id, "per-webhook delivery requires webhook_id");
  });
});

describe("pass-2 #1 scheduled-send approval bypass", () => {
  test("PATCH rejects scheduling non-draft state; sweep filters state=draft", async () => {
    const approvals = await readSrc("apps/api/src/routes/approvals.ts");
    assert.match(approvals, /Cannot schedule a draft in state/);
    assert.match(approvals, /draft\.state !== "draft"/);
    const hk = await readSrc("apps/worker/src/workers/housekeeping.ts");
    assert.match(hk, /eq\(schema\.drafts\.state,\s*"draft"\)/);
    assert.match(hk, /send_status,\s*"scheduled"/);
  });
});

describe("pass-2 #2 cross-org domain binds", () => {
  test("inbox/group/catch-all creation org-scopes domain and inbox targets", async () => {
    const inboxes = await readSrc("apps/api/src/routes/inboxes.ts");
    assert.match(inboxes, /eq\(schema\.domains\.id, body\.domain_id\),\s*eq\(schema\.domains\.org_id, p\.org_id\)/);
    // Alias bind is the same address-claim class as inbox create.
    assert.match(inboxes, /inboxes\/:id\/aliases[\s\S]*?domains\.org_id, p\.org_id/);
    assert.match(inboxes, /email_address domain must match domain/);
    const groups = await readSrc("apps/api/src/routes/groups.ts");
    assert.match(groups, /email_address domain must match/);
    assert.match(groups, /eq\(schema\.domains\.org_id, p\.org_id\)/);
    const admin = await readSrc("apps/api/src/routes/admin.ts");
    assert.match(admin, /inbox\.org_id !== p\.org_id \|\| inbox\.domain_id !== id/);
  });
});

describe("pass-2 #3 WebSocket expired keys + inbox scope", () => {
  test("ws authorize checks expires_at; wireUp scopes session inboxIds", async () => {
    const src = await readSrc("apps/api/src/lib/ws.ts");
    assert.match(src, /expires_at && .* < new Date\(\)/);
    assert.match(src, /computeVisibleInboxIds/);
    // Fail-closed member filter: reject when inboxIds set and event missing/out-of-set.
    assert.match(src, /if \(inboxIds !== null\)/);
    assert.match(src, /!evtInboxId \|\| !inboxIds\.includes\(evtInboxId\)/);
    const auth = await readSrc("apps/api/src/lib/auth.ts");
    assert.match(auth, /export async function computeVisibleInboxIds/);
  });
});

describe("pass-2 #4 DKIM private key redaction", () => {
  test("admin list/create redacts private keys; DomainSchema omits them", async () => {
    const admin = await readSrc("apps/api/src/routes/admin.ts");
    assert.match(admin, /export function redactDomain/);
    assert.match(admin, /items: rows\.map\(\(r\) => redactDomain/);
    assert.match(admin, /const safe = redactDomain\(created/);
    // GET domains must not return raw rows (only redacted map).
    assert.doesNotMatch(admin, /return c\.json\(\{ items: rows, total: rows\.length \}\);\n\}\);\n\n\/\*\* For a pod-scoped/);
    const schemas = await readSrc("packages/contracts/src/schemas.ts");
    assert.doesNotMatch(schemas, /dkim_private_key:\s*z\.string/);
  });

  test("redactDomain strips private key fields (real helper)", async () => {
    const ADMIN_SPEC = path.join(root, "apps/api/src/routes/admin.ts");
    const { redactDomain } = await import(ADMIN_SPEC);
    const out = redactDomain({
      id: "dom_1",
      name: "example.com",
      dkim_private_key: "-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----",
      dkim_previous_private_key: "OLD_SECRET",
      dkim_public_key: "PUB",
    });
    assert.equal(out.dkim_private_key, undefined);
    assert.equal(out.dkim_previous_private_key, undefined);
    assert.equal(out.dkim_public_key, "PUB");
    assert.equal(out.name, "example.com");
  });
});

describe("pass-2 #5 storage GC", () => {
  test("message/thread delete and retention call storage delete helpers", async () => {
    const msg = await readSrc("apps/api/src/routes/messages.ts");
    assert.match(msg, /deleteStorageForMessages/);
    assert.match(msg, /deleteStorageForThreads/);
    const gc = await readSrc("apps/api/src/lib/storage-gc.ts");
    assert.match(gc, /deleteStorageForDmarcReports/);
    assert.match(gc, /deleteStorageForDomain/);
    // Must NOT blindly delete domain DMARC on every inbox delete (sibling guard).
    assert.match(gc, /notInArray|siblings/);
    assert.match(gc, /dmarc_reports/);
    const hk = await readSrc("apps/worker/src/workers/housekeeping.ts");
    assert.match(hk, /reapThreadStorage|store\.delete/);
    assert.match(gc, /deleteStorageForInboxes/);
    assert.match(await readSrc("apps/api/src/routes/inboxes.ts"), /deleteStorageForInboxes/);
    assert.match(await readSrc("apps/api/src/routes/groups.ts"), /deleteStorageForInboxes/);
  });

  test("deleteStorageKeys + deleteDmarcRawXmlRefs remove put blobs (shipped GC)", async () => {
    process.env.DATABASE_URL ??= "postgres://localhost/myronai_test";
    process.env.BETTER_AUTH_SECRET ??= "test-secret-for-unit-storage-gc-32chars!!";
    delete process.env.S3_ACCESS_KEY;
    delete process.env.S3_SECRET_KEY;

    const STORAGE_SPEC = path.join(root, "packages/storage/src/index.ts");
    const GC_SPEC = path.join(root, "apps/api/src/lib/storage-gc.ts");
    const { getStore } = await import(STORAGE_SPEC);
    const { deleteStorageKeys, deleteDmarcRawXmlRefs } = await import(GC_SPEC);
    const store = getStore();

    // Message/attachment-style key
    const emlKey = `raw/${Date.now()}-msg.eml`;
    await store.put(emlKey, Buffer.from("From: a@b.com\n\nhello"), "message/rfc822");
    assert.equal((await store.get(emlKey)).toString().includes("hello"), true);
    await deleteStorageKeys([emlKey], store);
    await assert.rejects(() => store.get(emlKey));

    // DMARC raw_xml_ref path — put blob, run shipped GC entry that reaps refs
    const dmarcKey = `dmarc/${Date.now()}-report.xml`;
    await store.put(dmarcKey, Buffer.from("<feedback/>"), "application/xml");
    assert.ok(await store.get(dmarcKey));
    await deleteDmarcRawXmlRefs([dmarcKey], store);
    await assert.rejects(() => store.get(dmarcKey), /ENOENT|not found|no such file/i);
  });
});

describe("pass-2 #6 DMARC gzip bomb bounds", () => {
  test("parseDmarcReport returns null on gzip bomb without allocating GBs", async () => {
    const { parseDmarcReport, MAX_DMARC_INFLATED } = await import("@myronai/core");
    const { gzipSync } = await import("node:zlib");
    assert.ok(MAX_DMARC_INFLATED >= 1024 * 1024);
    // ~200MB of zeros compresses small; maxOutputLength must reject inflate.
    const bomb = gzipSync(Buffer.alloc(50 * 1024 * 1024));
    const t0 = Date.now();
    const result = parseDmarcReport(bomb);
    const elapsed = Date.now() - t0;
    assert.equal(result, null);
    assert.ok(elapsed < 10_000, `bomb parse took too long: ${elapsed}ms`);
  });

  test("parseDmarcReport still parses a tiny gzipped aggregate fixture", async () => {
    const { parseDmarcReport } = await import("@myronai/core");
    const { gzipSync } = await import("node:zlib");
    const xml = `<?xml version="1.0"?>
      <feedback>
        <report_metadata><org_name>google.com</org_name><report_id>r1</report_id>
          <date_range><begin>1700000000</begin><end>1700086400</end></date_range>
        </report_metadata>
        <policy_published><domain>example.com</domain></policy_published>
        <record>
          <row><source_ip>1.2.3.4</source_ip><count>2</count>
            <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated>
          </row>
        </record>
      </feedback>`;
    const gz = gzipSync(Buffer.from(xml));
    const parsed = parseDmarcReport(gz);
    assert.ok(parsed);
    assert.equal(parsed!.reporting_org, "google.com");
    assert.equal(parsed!.report_id, "r1");
  });
});

describe("pass-2 #7 attachment storage key uniqueness", () => {
  test("ingest and send paths include attId in storage key", async () => {
    const ingest = await readSrc("apps/worker/src/workers/ingest.ts");
    assert.match(ingest, /attachments\/\$\{id\}\/\$\{attId\}\/\$\{safeName\}/);
    const messages = await readSrc("apps/api/src/routes/messages.ts");
    assert.match(messages, /attachments\/\$\{id\}\/\$\{attId\}\//);
  });
});

describe("pass-2 #8 messages:write / labels:write on thread mutate", () => {
  test("scopes include messages:write; reader lacks it; agent/sender have it", async () => {
    const { ROLE_PRESETS, SCOPES, hasScope } = await import("@myronai/contracts");
    assert.ok((SCOPES as readonly string[]).includes("messages:write"));
    assert.equal(hasScope(ROLE_PRESETS.reader, "messages:write"), false);
    assert.equal(hasScope(ROLE_PRESETS.reader, "labels:write"), false);
    assert.equal(hasScope(ROLE_PRESETS.agent, "messages:write"), true);
    assert.equal(hasScope(ROLE_PRESETS.agent, "labels:write"), true);
    assert.equal(hasScope(ROLE_PRESETS.sender, "messages:write"), true);
  });

  test("handlers assertThreadWriteScopes for flags and labels", async () => {
    const src = await readSrc("apps/api/src/routes/messages.ts");
    assert.match(src, /assertThreadWriteScopes/);
    assert.match(src, /messages:write scope required/);
    assert.match(src, /labels:write scope required/);
  });
});

describe("pass-2 #9 waitForCode extraction", () => {
  test("extractVerificationCode prefers keyword-adjacent over year", async () => {
    const { extractVerificationCode } = await import(
      path.join(root, "packages/sdk-ts/src/index.ts")
    );
    const re = /\b([A-Z0-9]{4,8})\b/gi;
    const code = extractVerificationCode(
      "Verify your account",
      "© 2026 Acme Inc. Your verification code is 482913. Thanks!",
      null,
      re,
      true,
    );
    assert.equal(code, "482913");
  });

  test("extractVerificationCode supports alphanumeric ABC123", async () => {
    const { extractVerificationCode } = await import(
      path.join(root, "packages/sdk-ts/src/index.ts")
    );
    const re = /\b([A-Z0-9]{4,8})\b/gi;
    const code = extractVerificationCode("OTP", "Your code is ABC123", null, re, true);
    assert.equal(code, "ABC123");
  });

  test("python extract_verification_code handles groupless pattern (shipped SDK)", async () => {
    const { spawnSync } = await import("node:child_process");
    const py = `
import sys, re
sys.path.insert(0, ${JSON.stringify(path.join(root, "packages/sdk-py/src"))})
from myronai import extract_verification_code
# groupless custom pattern — must not IndexError on group(1)
code = extract_verification_code("hi", "Your code is 123456", None, re.compile(r"\\d{6}"), require_digit=False)
assert code == "123456", repr(code)
# keyword-adjacent over year
code2 = extract_verification_code(
    "Verify",
    "© 2026 Acme. Your verification code is 482913.",
    None,
    re.compile(r"\\b([A-Z0-9]{4,8})\\b", re.I),
    require_digit=True,
)
assert code2 == "482913", repr(code2)
print("OK", code, code2)
`;
    const result = spawnSync("python3", ["-c", py], { encoding: "utf8" });
    assert.equal(result.status, 0, `python failed: ${result.stderr || result.stdout}`);
    assert.match(result.stdout, /OK 123456 482913/);
  });
});

describe("pass-2 #10 deploy /api auth path", () => {
  test("docker nginx has location /api/", async () => {
    const conf = await readSrc("docker/web-nginx.conf");
    assert.match(conf, /location \/api\//);
    assert.match(conf, /proxy_pass http:\/\/api:8787/);
  });

  test("helm web nginx template and values route /api", async () => {
    const web = await readSrc("charts/myronai/templates/web-deployment.yaml");
    assert.match(web, /location \/api\//);
    const values = await readSrc("charts/myronai/values.yaml");
    assert.match(values, /path: \/api/);
    const ingress = await readSrc("charts/myronai/templates/ingress.yaml");
    assert.match(ingress, /api-auth/);
  });
});

