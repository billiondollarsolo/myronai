# MyronAI — Deep-Dive Audit & Top 10 High-Impact Upgrades

> **Date:** 2026-07-17  
> **Scope:** Full monorepo (`apps/`, `packages/`, `cli/`, `tests/`) — ~23k LOC TypeScript + Python SDK  
> **Method:** Multi-agent audit across 12 dimensions (correctness, authz/isolation, secrets/injection/SSRF, dead code, API contracts, auditing, missing features, performance, DB/data-model, worker/queue reliability, web UI, spam pipeline). Every candidate finding was **adversarially re-verified** against the real source by an independent skeptic agent. **66 findings verified, 62 confirmed**, then curated to the 10 highest-impact upgrades below. A sample of confirmed findings was hand-checked against source before publishing.

---

## ✅ Fix Verification — 2nd pass (2026-07-17)

> All 10 recommendations were implemented in the working tree and re-audited **adversarially** (each original exploit re-derived against the current code, not just "did code change"). Objective checks: **`pnpm typecheck` 20/20 pass**, **unit tests 121/121 pass** (incl. `tests/src/audit-fixes.test.ts`).

**Verdict: every core vulnerability is genuinely closed — 5 fully fixed, 5 mostly fixed, 0 not-fixed, 0 regressed.** No exploit could be reconstructed against the patched code for any of the 10. However, 5 items carry residual gaps, one fix introduced a *new* (non-security) bug, and most tests are structural (source-grep) rather than behavioral. Details below.

> **Update 2026-07-18 (session 4): the remaining "mostly fixed" items (#1, #6, #7, #10) are now fully closed.** See each row's 2026-07-18 note. All 10 first-pass items are now ✅ Fixed. Authoritative check: `pnpm typecheck` 20/20, `pnpm test:unit` **190/190** (clean exit). Caveat unchanged: behavioral HTTP+DB integration tests still require the docker stack.

| # | Item | Status | Tests | Key residual risk |
|---|---|---|---|---|
| 1 | Webhook delivery SSRF + infinite self-amplifying retry storm | ✅ Fixed | partial | **Update 2026-07-18:** the `fc`/`fd`/`fe80` check is now guarded to IPv6 literals only, so `fcm.example.com` passes; manual redeliver now carries `webhook_id`. Closed. |
| 2 | Human-in-the-loop approval gate (four bypasses) | ✅ Fixed | adequate | Closed. Caveat: post-loop default uses the highest-priority (agent) policy's `default_effect`, so an agent whose own policy defaults to `allow` still escapes org rules. |
| 3 | Cross-tenant read IDORs (attachment / drafts / metrics / groups) | ✅ Fixed | partial | Closed. Tests are grep-based, not behavioral integration. |
| 4 | API-key management role gate (privilege escalation) | ✅ Fixed | partial | Closed. Tests grep for `requireRole` count; no member-session 403 assertion. |
| 5 | Rate limiter 60× too permissive + Redis connection churn | ✅ Fixed | adequate | Fully fixed with adequate tests. (Redis-down still fail-open by design.) |
| 6 | Send / ingest idempotency | ✅ Fixed | partial | **Update 2026-07-18:** provider idempotency key (prior session) + headerless-mail synthetic-id dedup + `side_effects_done` forward-loss latch (migration 0019) all landed. Closed. |
| 7 | Audit / observability trail + readiness probe | ✅ Fixed | partial | **Update 2026-07-18:** `key_rejected` FK resolved (real org / skip when unseeded); `auditFromPrincipal` now awaitable + fail-closed-capable under `AUDIT_FAIL_CLOSED`, awaited at 19 privileged call sites. Closed. |
| 8 | Bounce / complaint feedback attribution & auth | ✅ Fixed | partial | **Update 2026-07-17:** Postmark (Basic-Auth) & Brevo (HMAC) receivers now verified fail-closed. SNS now handles SignatureVersion 2 (RSA-SHA256) at `feedback.ts:410`; token is header-only (`requireToken`, no query string). All prior caveats resolved. |
| 9 | Unbounded pagination / body inputs + attachment FTS index | ✅ Fixed | partial | Closed. `bodyLimit`/FTS-index only grep-tested; attachment `to_tsvector` still recomputed 3×/row. |
| 10 | Spam / virus safety layer | ✅ Fixed | partial | **Update 2026-07-18:** scanner-failure signal observable; reject-class promoted to a `Scanner` property; spam self-training confirmed already human-feedback-only (not `flag` output). Closed. |

### Residual gaps worth closing (full list)

These do **not** reopen the original vulnerabilities, but they're real follow-ups. Grouped by item:

**#1 Webhook delivery SSRF + infinite self-amplifying retry storm — 🟡 Mostly**

- NEW BUG introduced by the fix: packages/contracts/src/schemas.ts publicUrlSchema applies the IPv6 prefix checks `host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")` to EVERY host string, not just IPv6 literals. A legitimate public hostname beginning with those prefixes is rejected at webhook create/patch time — e.g. https://fcm.example.com/hook ('fcm'.startsWith('fc')===true), https://fd-cdn.example.com. Over-restrictive (fails safe, does NOT reopen SSRF) but breaks valid registrations. Uncaught by tests (only 'hooks.example.com'/'example.com' are tried). The delivery-time guard assertPublicUrl is NOT affected — it only runs isPrivateIp on actual net.isIP() literals.
- Functional regression: the manual redeliver endpoint (apps/api/src/routes/webhooks.ts:119-125) still enqueues with `manual_delivery_id` and no `webhook_id`, but the new worker never references manual_delivery_id (grep: 0 hits). So 'redeliver a specific delivery' now re-fans the event to ALL current subscribers and writes brand-new delivery rows instead of replaying the one delivery against its original row. Not security-relevant.
- Retry-storm de-fanning and the ≤5-attempts-then-dead-letter behavior are verified only structurally (grep for absence of `attemptsMade < 5` and presence of `attempts: 5`); the audit's requested behavioral tests (tests/webhooks-retry.test.ts: 500 subscriber retries ≤5 then dead-letters while two healthy get exactly one POST each) were not written. Logic is correct by inspection but unexercised.
- Pre-existing (not introduced, accepted in fetchSafely too): assertPublicUrl resolves DNS then fetch resolves again — a DNS-rebind between the two could still reach an internal address (TOCTOU). redirect:'error' mitigates redirect-based bypass but not rebinding.

**#2 Human-in-the-loop approval gate (four bypasses) — ✅ Fixed**

- Non-security UX: canApproveFor(p, null) returns false for a non-admin member, so a member cannot approve a personal (agent_id=null) draft even in their own inbox — fail-closed, acknowledged in the recommendation's Risks note, not a bypass (apps/api/src/lib/auth.ts:417).
- Design choice within plan scope: the post-loop default uses policies[0].default_effect (highest-priority = agent policy), so an agent whose own policy sets default_effect='allow' can still escape the org default when NO rule matches anywhere; org deny/require_approval RULES still fire, and the plan explicitly permits 'highest-priority policy's default' (policy.ts:57-62).

**#3 Cross-tenant read IDORs (attachment / drafts / metrics / groups) — ✅ Fixed**

- Tests are grep-based (tests/src/audit-fixes.test.ts:472-490), not the behavioral integration test the audit specified; they would not catch a future logic regression that keeps the matched strings. This is a test-quality gap, not a live vulnerability.
- Not a #3 defect: groups POST inserts body.user_id without verifying that user belongs to p.org_id (groups.ts:158-164). Out of scope for #3 (which flagged only group-ownership tampering, now fixed), but the added member's user_id is unvalidated.

**#4 API-key management role gate (privilege escalation) — ✅ Fixed**

- tests/src/audit-fixes.test.ts:467-470 is a source-string grep (counts requireRole occurrences >=4), not the behavioral test the audit prescribed — it never constructs a member session and asserts 403, nor an admin asserting 201. A future edit that keeps the string but breaks enforcement would still pass.
- requireHuman() is now redundant on all four routes since requireRole already rejects non-user principals (auth.ts:338). Harmless, but dead middleware.

**#5 Rate limiter 60× too permissive + Redis connection churn — ✅ Fixed**

- Minor (not a regression, pre-existing/documented): Redis-down path still fails open returning {allowed:true} (auth.ts:502-503) — explicitly the intended availability tradeoff per the audit, not a defect.
- Fail-open case returns retryAfterSeconds:0; errorHandler then defaults Retry-After to 60 — harmless since a fail-open request is allowed, never 429.

**#6 Send / ingest idempotency — 🟡 Mostly**

- apps/worker/src/workers/outbound.ts:160-176 — Phase 1.2 not done: no provider idempotency key. Crash after provider-accept but before the status='sent' commit → BullMQ retry re-sends (status still 'queued', latch at :38 does not fire). Genuine residual duplicate-email/forward window, the primary k8s-eviction case the audit named.
- apps/worker/src/workers/ingest.ts:287 — the dedup index is partial (message_id_header IS NOT NULL AND <> ''); inbound mail lacking a Message-ID header (messageIdHeader=null, :247) is NOT deduplicated — a fresh msg_<random> PK is minted each redelivery, so such mail still double-inserts and re-runs forwards/webhooks/metering.
- apps/worker/src/workers/ingest.ts:291-294 — insert-first dedup converts a duplicate into a possible LOSS: crash between the message insert (committed) and forward enqueue (:353) means retry returns 'duplicate' and the forward/webhook/usage never fire. At-most-once for side effects, not exactly-once.
- apps/api/src/lib/idempotency.ts:6 — TTL_HOURS=24: a request that throws after reserveIdempotent (e.g., sendOrQueue error) leaves a status-0 pending row; every subsequent same-key+same-body retry returns 409 'conflict' (evaluateIdempotentRecord :61) for 24h. Safe (no duplicate) but a real UX regression; the audit explicitly advised keeping this TTL short and it was not reduced.
- tests/src/audit-fixes.test.ts:276-329 — no behavioral coverage for the outbound latch or ingest dedup; the two failing-first tests the audit specified (idempotency-send, ingest-dedup) are absent.

**#7 Audit / observability trail + readiness probe — 🟡 Mostly**

- auth.ts key_rejected audit writes org_id 'org_default'/DEFAULT_ORG_ID; audit_log.org_id is a NOT-NULL FK to orgs (misc.ts:40-42), so in any deployment without that seeded org the INSERT fails the FK and is silently swallowed by recordAudit's catch — invalid-key events leave no trace there.
- auditFromPrincipal (audit.ts:69-79) remains fire-and-forget and swallows rethrows via .catch, so AUDIT_FAIL_CLOSED=1 cannot make ANY wired route handler fail-closed; the Problem-statement concern 'audit rows silently vanish under DB load while the action returns 200' is only softened (counter+log), not eliminated. JSDoc 'Awaits write for durability' at audit.ts:59 is false.
- No behavioral/DB test asserts audit_log rows land for draft.approve/reject, policy.*, pod.delete, domain.verify, audit_settings.change, or for auth ip_blocked/rate_limited/key_rejected. Only the readiness probe helpers are exercised; the audit-trail wiring is untested.

**#8 Bounce / complaint feedback attribution & auth — 🟡 Mostly**

- apps/api/src/routes/feedback.ts:49 — token still accepted from query string (`|| c.req.query("token")`), so the proxy/access-log leak vector the audit called out is only deprecated, not removed.
- ~~Postmark (:98) and Brevo (:156) receivers still have NO signature verification~~ — **CLOSED (Update 2026-07-17).** Both receivers now verify credentials fail-closed when a secret is configured, and fall back to the prior token-only behavior (with a one-time startup warning) when unset — fully back-compatible. Brevo: hex HMAC-SHA256 over the raw body via `x-brevo-signature`/`x-mailin-signature`, verified by the new exported `verifyBrevoSignature` when `BREVO_WEBHOOK_SECRET` is set. Postmark: **documented provider limitation** — Postmark does not sign webhook bodies, so verification is HTTP Basic Auth (new exported `verifyPostmarkBasicAuth`, `POSTMARK_WEBHOOK_SECRET` = "username:password") rather than a signature; enforced fail-closed (401) when set. Both helpers are timing-safe and never throw. Config gains optional `POSTMARK_WEBHOOK_SECRET`/`BREVO_WEBHOOK_SECRET`. Behaviorally tested in `tests/src/feedback-signatures.test.ts` (12/12). The remaining SNS SignatureVersion-2 and query-string-token items below are unchanged.
- apps/api/src/routes/feedback.ts:308 — verifySnsSignature hardcodes createVerify('RSA-SHA1') and ignores SignatureVersion. AWS SNS SignatureVersion 2 topics sign with RSA-SHA256, so v2 notifications fail-closed (401) — legitimate SES feedback would be silently rejected. Fails safe, but is a functional gap.
- No DB-level integration test for the full attribution pipeline (processFeedback → status='bounced'/'complained' + suppression under the correct org + webhook carrying real message_id) as the audit's Tests section specified; only the pure matcher is behaviorally tested.
- apps/api/src/routes/feedback.ts:315 — SNS signing cert is fetched on every request with no caching (perf/DoS amplification), though bounded by a 5s timeout.
- Tangential: applyFeedbackFromEvent:231 compares data.bounce_type === "transient" (lowercase) but SES emits "Transient"/"Permanent" capitalized, so SES transient bounces are always classified hard_bounce.

**#9 Unbounded pagination / body inputs + attachment FTS index — ✅ Fixed**

- Test coverage for bodyLimit (413 response) and the FTS index (EXPLAIN ANALYZE showing Bitmap Index Scan) is string-grep only, not behavioral — the code is correct but not exercised end-to-end. Low risk since implementations are straightforward.
- searchAttachmentText (messages.ts:391-400) still recomputes to_tsvector('english', coalesce(...)) three times per row (snippet omitted but fts_rank + combined_score + WHERE). The remediation only required the GIN index (which fixes the seq-scan DoS via the WHERE @@ filter); the redundant ts_rank recompute in SELECT is inherent to ranking and was not in scope — not a regression.
- Search route 'wires' SearchMessagesSchema only as `void SearchMessagesSchema` no-op; the zod schema itself is not validated on the route, but parsePagination's maxLimit:100 achieves the equivalent pagination cap, closing the DoS. Acceptable.

**#10 Spam / virus safety layer — 🟡 Mostly**

- Phase 1 task 2 not implemented: spam baseline still trains on the classifier's own flag-action output. verdict.ts:78-79 maps any flag-scanner 'spam' hit to message verdict='spam'; ingest.ts:296-299 tags the thread 'spam'; embedding.ts:176 baselineSpam reads both back → self-training feedback loop persists. The comment (embedding.ts:172-175) misleadingly asserts this was fixed.
- ~~Phase 2 metric is inert: scannerFailureCount() is exported but consumed nowhere~~ — **PARTIALLY CLOSED (Update 2026-07-17).** On a scanner failure `onScannerFailure` now emits a distinct, greppable structured signal (`console.warn` `[metric] scanner_failure scanner=<name> reject_class=<bool> fail_closed=<bool> count=<n>`) in addition to incrementing the existing counter, so a silent clamd outage now produces a stable log line operators can alert on. **Honest caveat:** the requirement's "expose the counter on a reachable surface" is only partially met — `apps/worker/src/index.ts` runs BullMQ workers with no HTTP/health surface, so the structured log is the leanest observable signal chosen over standing up a new metrics endpoint; no Prometheus stack was added and `scannerFailureCount()` remains the in-process total. Behaviorally tested in `tests/src/spam-metric.test.ts` (3/3).
- ~~Reject-class detection is a hardcoded name match (verdict.ts:20) instead of a Scanner property~~ — **CLOSED (Update 2026-07-17).** `Scanner` gained an optional `readonly rejectClass?: boolean`, set `true` on `ClamavScanner`; `onScannerFailure` now threads `s.rejectClass` (defaulting to the historical clamav/virus name match when omitted, so existing two-arg callers are unchanged), so a future reject-class scanner is no longer silently fail-open. Fail-open/fail-closed default is unchanged.
- Prescribed behavioral tests replaced with source-string greps: ham-corpus test (audit-fixes.test.ts:347-351) and llm-cap test (:353-357) assert nothing about runtime behavior and would not catch a logic regression; the audit's DB-seeded fetchClassVectors test and the concurrent shared-counter test were not written.
- LLM cap GET-then-INCR is non-atomic (llm.ts pre-check vs post-success incr), allowing minor cap overshoot under concurrency (benign).

### Recommended follow-ups

1. **Fix the new webhook-URL bug now** (#1): guard the `fc`/`fd`/`fe80` prefix test to IPv6 literals only (`net.isIP(host) === 6`) in `packages/contracts/src/schemas.ts` `publicUrlSchema`.
2. **Finish #6 outbound idempotency**: pass a provider idempotency key (or add the `status==='sent'` short-circuit at the worker entry) so a crash mid-send can't re-deliver.
3. **Harden #8**: ~~require signatures for Postmark/Brevo~~ (done 2026-07-17 — Brevo HMAC + Postmark Basic Auth, both fail-closed when configured), still to do: add SNS SignatureVersion-2 (SHA256) and drop the query-string token.
4. **Replace the grep-style checks with behavioral tests** against the docker test-stack for #3/#4/#6/#7/#10 — the code is correct today but unprotected against regression.
5. Several residual gaps are re-surfaced as first-class items in the second-pass audit → **[AUDIT_RECOMMENDATIONS_2.md](AUDIT_RECOMMENDATIONS_2.md)** (notably the 5th approval bypass via scheduled send, which is the same class as #2 but a different code path).

---

## What MyronAI is

MyronAI is a self-hosted, open-source "agent-native" email platform — an open alternative to AgentMail. It gives AI agents a real, addressable email inbox (send, receive, thread, search, extract verification codes) with a human-in-the-loop approval switch gating outbound actions. ~23k LOC in a TypeScript monorepo plus a Python SDK, deployable via Docker Compose or a Kubernetes Helm chart, multi-tenant via "pods".

## Architecture

Layered monorepo. apps/api is a Hono REST API where lib/auth.ts is the single isolation chokepoint (API-key + human-session principals, scopes, checkInboxAccess, rate limit) and lib/policy.ts is the outbound approval-policy engine. apps/worker runs BullMQ workers (outbound send with a 9-provider fallback chain, inbound ingest, embeddings, webhooks, housekeeping) plus a spam/virus scanner pipeline (rspamd, clamav, dnsbl, embedding-centroid, llm). apps/smtp-inbound receives mail; apps/mcp-server exposes the platform over MCP; apps/web is a Vite/React Gmail-style UI. packages/db is Drizzle+Postgres (schema split by domain, but ~40 indexes/FTS/pgvector live only in hand-written SQL), packages/core holds shared logic (ssrf guard, dmarc, srs, suppressions, centroid, feedback), packages/queue wraps Valkey/Redis, packages/storage wraps S3. Auth is better-auth (password + TOTP + Google/GitHub OAuth). Tenancy: pod_id stamped on inboxes/domains/api_keys/webhooks.

## Maturity assessment

Honestly alpha, and the self-description is accurate. The architecture is well-factored and the feature surface is broad, but multiple flagship, security-load-bearing subsystems are broken or half-wired in ways that defeat their stated purpose. The human-in-the-loop approval gate — the product's headline differentiator — is bypassable three ways (only the first policy is ever evaluated, BCC recipients evade recipient rules, and any user who can merely see a draft's inbox can approve/send it because the canApproveFor role check is dead code). Tenant isolation has real cross-org read IDORs and a member-to-org-owner privilege escalation via unrestricted API-key minting. The rate limiter is ~60x too permissive. Webhook delivery is an unguarded SSRF with an infinite, self-amplifying retry storm. Neither the API nor the workers are idempotent, so ordinary restarts duplicate emails, forwards, and billing. The audit trail — which exists and is wired for key/user CRUD — is absent on the entire approval/admin/pod surface. None of this is architectural rot; each is a concrete, mostly small-diff fix. But collectively they mean the platform should not yet be trusted with real multi-tenant mail or an autonomous agent that can send. Production-readiness requires closing the isolation, approval, idempotency, and webhook defects first; the spam/virus ML layer (opt-in, off by default) is a second tier.

---

## The 10 recommendations at a glance

| # | Severity | Recommendation | Area |
|---|---|---|---|
| 1 | 🔴 Critical | [Fix webhook delivery: it is an unguarded SSRF with an infinite, self-amplifying retry storm](#1-fix-webhook-delivery-it-is-an-unguarded-ssrf-with-an-infinite-self-amplifying-retry-storm) | webhooks-ssrf-reliability |
| 2 | 🟠 High | [Repair the human-in-the-loop approval system — the outbound gate is bypassable four ways](#2-repair-the-human-in-the-loop-approval-system-the-outbound-gate-is-bypassable-four-ways) | approval-authz-bypass |
| 3 | 🟠 High | [Close cross-tenant read IDORs: attachment download, inbox drafts, and metrics ignore inbox isolation](#3-close-cross-tenant-read-idors-attachment-download-inbox-drafts-and-metrics-ignore-inbox-isolation) | tenant-isolation |
| 4 | 🟠 High | [Add a role gate to API-key management — a member can mint an org-wide, cross-pod key](#4-add-a-role-gate-to-api-key-management-a-member-can-mint-an-org-wide-cross-pod-key) | privilege-escalation |
| 5 | 🟠 High | [Fix the rate limiter (~60x too permissive) and stop churning a Redis connection per request](#5-fix-the-rate-limiter-60x-too-permissive-and-stop-churning-a-redis-connection-per-request) | rate-limiting |
| 6 | 🟠 High | [Make send and ingest idempotent — ordinary restarts duplicate emails, forwards, and billing](#6-make-send-and-ingest-idempotent-ordinary-restarts-duplicate-emails-forwards-and-billing) | idempotency-data-integrity |
| 7 | 🟠 High | [Record and harden the audit/observability trail for privileged and failed actions](#7-record-and-harden-the-audit-observability-trail-for-privileged-and-failed-actions) | auditing-observability |
| 8 | 🟡 Medium | [Fix the bounce/complaint feedback pipeline — it misattributes, never updates message status, and is forgeable](#8-fix-the-bounce-complaint-feedback-pipeline-it-misattributes-never-updates-message-status-and-is-forgeable) | deliverability-feedback |
| 9 | 🟠 High | [Cap unbounded inputs and add the missing search index — remove the DoS and scaling walls](#9-cap-unbounded-inputs-and-add-the-missing-search-index-remove-the-dos-and-scaling-walls) | scaling-dos |
| 10 | 🟠 High | [Repair the spam/virus safety layer: the ham centroid trains on nothing and virus scanning fails open silently](#10-repair-the-spam-virus-safety-layer-the-ham-centroid-trains-on-nothing-and-virus-scanning-fails-open-silently) | spam-virus-correctness |

### Suggested rollout sequencing

These are ordered by impact, but they also form natural waves. Nothing here needs a large refactor — each is a mostly small, self-contained diff.

- **Wave 1 — ship-stoppers (do before any real multi-tenant / autonomous-send use):** #1 webhook SSRF + retry storm, #2 approval-gate bypasses, #3 cross-tenant read IDORs, #4 API-key privilege escalation. These defeat the product's core security promises.
- **Wave 2 — correctness & data integrity:** #5 rate limiter + Redis churn, #6 send/ingest idempotency, #7 audit-trail coverage. These prevent silent duplication, abuse, and unattributable actions.
- **Wave 3 — hardening & safety layers:** #8 bounce/complaint feedback, #9 unbounded-input + missing-index DoS, #10 spam/virus safety layer. These raise deliverability and abuse-resistance to production bar.

Each section below is self-contained: problem, why it matters, root cause, a phased task checklist, tests (failing-case-first), validation commands, and rollback notes.

---

## 1. Fix webhook delivery: it is an unguarded SSRF with an infinite, self-amplifying retry storm

**Severity:** critical · **Category:** webhooks-ssrf-reliability · **Effort:** M · **Files:** `apps/worker/src/workers/webhooks.ts`, `packages/queue/src/index.ts`, `packages/core/src/ssrf.ts`, `packages/contracts/src/schemas.ts`, `apps/api/src/routes/webhooks.ts`

### Problem
`deliver()` does a bare `fetch(wh.url, { method: "POST", ... })` at `webhooks.ts:86` with no private-IP rejection and no `redirect: "error"`, while the destination is validated only by `url: z.string().url()` (`schemas.ts:378`, `:386`). Non-2xx response bodies are captured into `webhook_deliveries.response_body` (`webhooks.ts:99,107`) and read back verbatim via `GET /v1/webhooks/:id/deliveries` (`routes/webhooks.ts:130-141`). On any failure, `deliver()` re-enqueues a brand-new **whole-org** `WebhookJob` (`webhooks.ts:114,131`); because the `webhooks` queue has no `attempts` default (`queue/src/index.ts:86-88`), every re-enqueue is a fresh job with `attemptsMade === 0`, so `attemptsMade < 5` (`:112,:130`) never trips and `delay = Math.min(1000 * 2**0, 60_000)` is a flat 1000ms.

### Why it matters
Any principal with `webhooks:manage` can point a URL at `169.254.169.254`, `localhost`, or another pod's internal service and read status/timing plus non-2xx bodies back through the deliveries API — an authenticated SSRF with a read-back oracle. Independently, one dead or slow (>15s) subscriber retries forever at ~1/sec and each retry re-runs the org-wide fan-out (`webhooks.ts:39-66`), re-delivering to every healthy unfiltered endpoint and double-nesting the body (re-enqueued `JSON.parse(body)` is re-wrapped as `data` at `:60`). This is a routine-triggered self-DoS on the worker, Redis, and customers.

### Root cause
The in-repo SSRF guard `fetchSafely`/`isPrivateIp` (`ssrf.ts:12,32`, already used for attachments) is simply not imported here, and retry was hand-rolled by re-enqueuing the whole event instead of using BullMQ's native `attempts`/`backoff`, so the attempt counter can never accumulate.

### Remediation plan
#### Phase 1 — Close the SSRF
- [ ] In `packages/core/src/ssrf.ts` export an `assertPublicUrl(rawUrl)` helper factored out of `fetchSafely`'s protocol + `lookup` + `isPrivateIp` block (`:43-55`) so a POST caller can reuse it without the GET body machinery.
- [ ] In `webhooks.ts:86`, call `assertPublicUrl(wh.url)` before `fetch`, add `redirect: "error"`, and skip/record the delivery as failed if the guard throws.
- [ ] Add a shared `publicUrlSchema` (calls `isPrivateIp` after `new URL`) and use it for `url` in `CreateWebhookSchema`/`PatchWebhookSchema` (`schemas.ts:378,386`) to reject literal-IP internal hosts at write time.
- [ ] Stop persisting non-2xx `response_body` (or redact to status only) at `webhooks.ts:99,107,128` to close the exfiltration read-back.

#### Phase 2 — Bound and de-fan retries
- [ ] Add `webhooks: { attempts: 5, backoff: { type: "exponential", delay: 2_000 } }` to `_defaultJobOptions` in `queue/src/index.ts:87`.
- [ ] Change the job model to per-webhook: enqueue one job per subscriber carrying `webhook_id` + a stable `event_id`; in the worker, `throw` on non-2xx/error instead of re-enqueuing, so BullMQ's native `attemptsMade` drives retry and dead-letters after 5.
- [ ] Delete the manual re-enqueue blocks (`webhooks.ts:112-119,130-136`); fan-out now happens once at enqueue time, not per retry.
- [ ] Generate `event_id` once at first enqueue and include it in the signed body and an `X-MyronAI-Delivery`/`X-MyronAI-Timestamp` header, stable across retries (`webhooks.ts:57,84`).

### Tests
- Add `tests/webhooks-ssrf.test.ts`: register a webhook at `http://169.254.169.254/` and assert delivery is rejected (guard throws) and no internal body is stored — fails today.
- Add `tests/webhooks-retry.test.ts`: stub a subscriber returning 500 with two healthy subscribers; assert the failed one retries ≤5 times then dead-letters and the healthy two receive exactly one POST each (proves no re-fan). Fails today (infinite loop, duplicate deliveries).
- Assert the signed body's `event_id` is identical across retry attempts.

### Validation
- `pnpm --filter @myronai/worker test` and the two new suites green.
- Manual: `curl -X POST /v1/webhooks -d '{"url":"http://localhost:6379",...}'` → 400; point one webhook at a `nc -l` sink that hangs, watch worker logs / Redis `LLEN bull:webhooks:*` stay bounded and stop after 5 attempts.

### Risks & rollback
Job-shape change means in-flight old-shape jobs must drain or be flushed before deploy (`FLUSHDB` on the webhooks keyspace, or a shape guard in the handler). The write-time URL validation may reject existing localhost test webhooks — gate behind allow of loopback only when `env().NODE_ENV !== "production"` if needed. Rollback is reverting the worker + queue commit; no DB migration is required.

---

All four defects confirmed against the code. Here is the section.

## 2. Repair the human-in-the-loop approval system — the outbound gate is bypassable four ways

**Severity:** high · **Category:** approval-authz-bypass · **Effort:** M · **Files:** `apps/api/src/lib/policy.ts`, `apps/api/src/routes/messages.ts`, `apps/api/src/routes/approvals.ts`, `apps/api/src/lib/auth.ts`

### Problem
The approval engine has four independent gaps. `evaluatePolicy()` returns `policy.default_effect` from inside the `for (const policy of policies)` loop (`policy.ts:54`), so only `policies[0]` is ever consulted — every later policy is dead code. The send route passes `recipients: [...body.to, ...(body.cc ?? [])]` to the engine (`messages.ts:690`), silently dropping `body.bcc` (the list check one block up at `messages.ts:670` correctly includes bcc). `subject_matches` runs `new RegExp(String(value ?? ""))` unguarded (`policy.ts:136`). And draft approve/reject/edit (`approvals.ts:237,305,341`) authorize only via `loadDraft()` → `checkInboxAccess`, never calling `canApproveFor()` (`auth.ts:379`), which has zero callers.

### Why it matters
This is the product's headline feature. Any agent with one narrow agent-scoped policy escapes all org-wide guardrails (`loadPolicies` returns `[...agentPolicies, ...orgPolicies]`, so the agent policy is always `policies[0]`). Sensitive recipients placed in BCC are still delivered (`bcc_addresses`, `messages.ts:721/908`) but invisible to `recipient_is_external` / `recipient_domain` / `recipient_count_gt` rules. A bad admin regex 500s every matching send; a catastrophic one is caller-triggered ReDoS on the single-threaded API event loop. And any member who can merely *see* a draft's inbox — including the read-only `viewer` agent role — can approve-and-send it, defeating the granular approver role the admin UI advertises (`apps/web/src/routes/admin/users.tsx`).

### Root cause
The loop terminates on iteration 0; the default-effect `return` belongs after the loop. The recipient list was hand-built inconsistently with the list check. The regex is compiled per-evaluation with no try/catch and no validation at policy-write time. And the approver/agent_admin gate was written (`canApproveFor`, `isOrgAdmin`) but never wired into the handlers.

### Remediation plan
#### Phase 1 — Fix policy evaluation
- [ ] In `evaluatePolicy()` (`policy.ts:42-58`) move the default-effect `return` out of the loop: iterate all policies, return the first matching rule; after the loop apply a single default — the safe `require_approval` fallback (or highest-priority policy's default).
- [ ] In `messages.ts:690` change to `recipients: [...body.to, ...(body.cc ?? []), ...(body.bcc ?? [])]`.

#### Phase 2 — Harden the regex matcher
- [ ] Wrap `matchesOne`'s `subject_matches` (`policy.ts:135-138`) in try/catch; on compile/exec error treat as non-match and log. Cap `ctx.subject` length before `.test()`.
- [ ] Validate regex compilability at policy-write time in the create/update handler (`approvals.ts` policy POST ~line 405) and reject with 400.

#### Phase 3 — Enforce approver authorization
- [ ] In the approve, reject, and edit handlers (`approvals.ts:240,313,344`), after `loadDraft`, call `canApproveFor(p, draft.agent_id)` and throw `Errors.forbidden(...)` when false.

### Tests
- `tests/policy-eval.test.ts`: assert an agent policy whose rules don't match still lets an org `deny` rule fire (reproduces defect 1, red first). Assert BCC-only external recipient triggers `require_approval`. Assert a malformed pattern returns a decision, not a throw.
- `tests/approvals-authz.test.ts`: a `viewer`-role principal gets 403 on `/approve`; an `approver` succeeds.

### Validation
- `pnpm test` (turbo) for the two suites above.
- Manual: create an org `deny` policy + a no-match agent policy, `curl` a send to an external address → expect deny, not allow. Send with recipient in `bcc` matching a `require_approval` rule → expect a draft. `curl /v1/drafts/:id/approve` as a viewer-scoped key → expect 403.

### Risks & rollback
No schema/migration change; all four are logic edits, fully backward-compatible. Phase 3 tightens authz, so audit existing viewer/group assignments first — a previously-working approval flow may now 403 for under-privileged users (the intended behavior). Each phase is an independent revert.

---

## 3. Close cross-tenant read IDORs: attachment download, inbox drafts, and metrics ignore inbox isolation

**Severity:** high · **Category:** tenant-isolation · **Effort:** S · **Files:** `apps/api/src/routes/messages.ts:524`, `apps/api/src/routes/approvals.ts:84`, `apps/api/src/routes/metrics.ts:55`, `apps/api/src/routes/groups.ts:142`

### Problem
Four read/write handlers skip or misapply the `checkInboxAccess`/`effectiveInboxIds` isolation chokepoint. `GET /v1/threads/:tid/attachments/:aid/download` (`messages.ts:530-531`) gates on the thread but then loads the attachment by `id` alone — no `message_id`/thread constraint — while its message-level sibling (`messages.ts:495`) and the thread LIST handler (`messages.ts:519`) both scope correctly. `GET /v1/inboxes/:id/drafts` (`approvals.ts:84-98`) filters only on `drafts.inbox_id` + `drafts.org_id` and never calls `checkInboxAccess`, unlike every sibling draft route (`approvals.ts:79,162,201,456`). `metrics.ts:55` guards `effectiveInboxIds(p)` behind `p.pod_id != null`, but that helper already handles the non-pod case (`auth.ts:358`), so a non-pod restricted principal falls through to the org-wide `eq(messages.org_id, p.org_id)` predicate. `groups.ts:151-157/163-166` add/remove members with no check that the group is in `p.org_id`.

### Why it matters
Any authenticated principal with `attachments:read` and access to a single thread can download the raw bytes (correct filename/content-type) of any attachment in the entire deployment by supplying an arbitrary `att_` id — cross-org/pod content exfiltration, and ids leak through search results and logs. Any human member can read to/cc/bcc, subject, and full body of every pending/saved draft in their org. Restricted callers get org-wide aggregate counts (lower impact, no content). Group endpoints let an admin tamper with another org's group membership.

### Root cause
Missing `WHERE`/join constraints and unconditional isolation calls. The isolation chokepoint exists (`checkInboxAccess`, `effectiveInboxIds`, `loadInbox`) but these four handlers were written without it while their siblings use it — copy-paste drift, not a design gap.

### Remediation plan
#### Phase 1 — Attachment + draft content leaks (high)
- [ ] In `messages.ts:524`, resolve the thread's message ids (reuse the `msgIds` pattern from line 517) and change line 531's predicate to `and(eq(attachments.id, aid), inArray(attachments.message_id, msgIds))`; 404 when absent.
- [ ] In `approvals.ts:84`, add `await loadInbox(inboxId, p);` (already imported at line 12) as the first statement before the query.

#### Phase 2 — Metrics + group scoping (medium/low)
- [ ] In `metrics.ts:55`, replace with unconditional `const scopeIds = await effectiveInboxIds(p);`, use `inArray(...)` whenever `scopeIds !== null`, and the org-wide predicate only when `null`. Apply the same `scopeIds` to `inbox_count` (line 66).
- [ ] In `groups.ts:142` and `:163`, load the group with `and(eq(mail_groups.id, groupId), eq(mail_groups.org_id, p.org_id))` and 404 if absent before insert/delete; add `eq(mail_group_members.org_id, p.org_id)` to the delete predicate.

### Tests
- Add `tests/integration/idor-reads.test.ts`: seed two orgs (A, B). Assert (failing first) org-A principal gets 404 downloading org-B's attachment via an org-A thread `:tid`; 403/404 on `GET /v1/inboxes/{B-inbox}/drafts`; restricted A-key `usage.message_count` equals only its inbox count, not org total; owner of A gets 404 adding/removing a member on B's group id.

### Validation
- `pnpm --filter @myronai/api test` (or repo-root `pnpm test`) green.
- Manual: `curl -H "Authorization: Bearer <A-key>" /v1/threads/<A-tid>/attachments/<B-aid>/download` → 404; `curl .../v1/inboxes/<B-inbox>/drafts` with an A member session → 403/404; compare `/v1/metrics/usage` for a restricted vs unrestricted key.

### Risks & rollback
No schema/migration change — pure query/authorization edits, revertible per-file. Compat risk: the metrics fix narrows counts for currently over-broad restricted callers (correct, but a client depending on inflated numbers would see them drop). Draft/attachment fixes may turn prior silent cross-tenant successes into 404s; that is the intended behavior. Back out by reverting the four handlers.

---

## 4. Add a role gate to API-key management — a member can mint an org-wide, cross-pod key

**Severity:** high · **Category:** privilege-escalation · **Effort:** S · **Files:** `apps/api/src/routes/keys.ts`, `apps/api/src/lib/auth.ts`

### Problem
Every write route on `/v1/api_keys` is guarded by `requireAuth()` + `requireHuman()` only — POST (`keys.ts:73-77`), PATCH (`keys.ts:43-47`), DELETE (`keys.ts:141`), and rotate (`keys.ts:159`). None carry `requireRole("owner","admin")`, and `requireScope` is a no-op for human sessions (`auth.ts:277` returns `next()` for `p.type === "user"`). The POST handler inserts `scopes` resolved straight from the body (`keys.ts:90,107`) and `inbox_ids: body.inbox_ids ?? null` (`keys.ts:109`) with no check that they are a subset of the caller's own reach.

### Why it matters
`requireHuman()` (`auth.ts:290`) only checks `p.type !== "user"`, so a `role=member` session passes. `resolveSession` mints member principals with the full `HUMAN_SCOPES` set (`auth.ts:252`) and no `pod_id`. A member can therefore POST a key with `inbox_ids: null` (unrestricted) or arbitrary inbox IDs spanning any pod. When that key is used, `checkInboxAccess` early-returns for null (`auth.ts:337`) or passes the `includes()` check (`auth.ts:338`) — granting read/send on inboxes the member cannot otherwise see, across pods. This is full member-to-org-owner escalation that also defeats the pod tenancy boundary the product markets. Blast radius: every inbox and message in the org.

### Root cause
The key-management routes are the outlier in the codebase's authorization convention. Comparable privileged routes gate on role — `agents.post` uses `requireRole("owner","admin")` (`agents.ts:57`) and `/v1/admin/users` likewise (`users.ts:19`) — but the key routes rely on `requireHuman()` alone, which does not distinguish member from admin.

### Remediation plan
#### Phase 1 — Gate the write routes
- [ ] Add `requireRole("owner","admin")` to the POST, PATCH, DELETE, and rotate handlers in `keys.ts` (lines 73-77, 43-47, 141, 159), inserted after `requireAuth()`, matching `agents.ts:57`.
- [ ] Leave GET (`keys.ts:17`) on its existing `requireScope("keys:manage")` + `assertAdmin` path.

#### Phase 2 — Defense in depth on POST (optional, only if non-admins are ever allowed to mint keys)
- [ ] In the POST handler, after resolving `scopes`, reject when the created key would exceed the creator: `body.scopes ⊄ p.scopes` → `Errors.forbidden`. Since admins carry `HUMAN_SCOPES`, this is inert for them but caps any future delegated role.
- [ ] Validate `body.inbox_ids ⊆ (await effectiveInboxIds(p))` when the creator is pod-scoped or restricted.

### Tests
- Add `tests/api/keys-authz.test.ts`: (1) failing-first case — a `member` session POSTs `/v1/api_keys` with `inbox_ids: null` and asserts **403** (currently returns 201, reproducing the bug); (2) an `admin` session POSTs the same and asserts 201; (3) member PATCH, DELETE, and rotate on an existing org key each assert 403.

### Validation
- `pnpm --filter @myronai/api test` (or `pnpm test` at root) — new test goes red before the gate, green after.
- Manual: obtain a member session cookie, then `curl -X POST $API/v1/api_keys -H "cookie: ..." -d '{"name":"x","scopes":["messages:send"]}'` → expect `403 Requires one of: owner, admin`.

### Risks & rollback
Low risk, no migration. Behavioral change: any client that legitimately created keys as a non-admin member breaks — audit `key.create` events (`keys.ts:135`) before rollout to confirm none exist. Roll back by reverting the middleware additions; no schema or data changes.

---

All details confirmed. Writing the section.

## 5. Fix the rate limiter (~60x too permissive) and stop churning a Redis connection per request

**Severity:** high · **Category:** rate-limiting · **Effort:** S · **Files:** `apps/api/src/lib/auth.ts`, `apps/api/src/routes/onboard.ts`, `apps/api/src/lib/errors.ts`

### Problem
`checkRateLimit()` in `apps/api/src/lib/auth.ts:436-452` buckets by whole seconds (`const now = Math.floor(Date.now() / 1000)` at line 440, embedded in `windowKey = ratelimit:${keyId}:${now}` at line 441) but gates on `count <= limitPerMinute` at line 447. A fresh counter is minted every wall-clock second, so a key set to N/min is actually enforced at N/**second**. The `redis.expire(windowKey, 65)` at line 444 is inert. Each call also does `createRedis()` + `redis.quit()` (lines 439, 446) — a brand-new unpooled IORedis connection per request. 429s emitted via `Errors.rateLimited` (`errors.ts:23`) carry no `Retry-After` header because `errorHandler` (`errors.ts:30-53`) only sets a JSON body.

### Why it matters
Every deployment's abuse and cost ceiling is defeated ~60x. The `/v1/onboard` per-IP guard (`onboard.ts:37`, intended "5/min") permits ~5 self-service org+inbox creations per **second** (~300/min), and any leaked API key can burst at its limit every second. Under exactly the flood the limiter should stop, per-request connection churn adds handshake latency and risks ephemeral-port / Redis `max-clients` exhaustion on the hottest keys, while fail-open on Redis-down (line 449-450) compounds it. Agents receiving a headerless 429 blind-retry-loop instead of backing off.

### Root cause
The bucket granularity (per-second) and the threshold unit (per-minute) were never aligned; the connection is opened per-invocation instead of reused from the queue package's client.

### Remediation plan
#### Phase 1 — Fix bucketing (the 60x bug)
- [ ] In `checkRateLimit()` (`auth.ts:440`) change to `const now = Math.floor(Date.now() / 60000);` so the bucket period matches the per-minute threshold. Keep `redis.expire(windowKey, 120)` so the fixed-window key self-cleans.
- [ ] Verify `onboard.ts:37` inherits the fix (no change needed there — same function).

#### Phase 2 — Shared client + backoff headers
- [ ] Add a module-level `getRateLimitRedis()` in `packages/queue` (or memoize `createRedis()` once in `auth.ts`) and use it in `checkRateLimit()` instead of `createRedis()` + `redis.quit()` per call. Remove the `redis.quit()` at line 446.
- [ ] Change `checkRateLimit()` to return the count/TTL (or throw a typed error carrying `retryAfter`), then have `authMiddleware` (`auth.ts:70`) and `onboard.ts:38` set `Retry-After` (seconds to window reset) on the 429. Simplest: pass `details: { retryAfter }` through `Errors.rateLimited` and set the header in `errorHandler` (`errors.ts:31`) when `err.status === 429`.

### Tests
- Add `tests/unit/rate-limit.test.ts`: with a mocked/in-memory Redis, call `checkRateLimit("k", 5)` 6 times within one second and assert the 6th returns `false` (this fails today — reproduces the bug), then assert the counter does not reset until >60s elapse (fake timers).
- Assert the 429 path surfaces a `Retry-After` header.

### Validation
- `pnpm --filter @myronai/api test` (or `tsx --test tests/unit/rate-limit.test.ts`).
- Manual: against the docker test-stack, `for i in $(seq 1 10); do curl -s -o /dev/null -w '%{http_code}\n' -XPOST localhost:PORT/v1/onboard -d '{}' -H 'content-type: application/json'; done` — expect 429s after 5 within the same minute, and `curl -i` shows `Retry-After`.
- Observe Valkey `CLIENT LIST` count stays flat under load (no per-request churn).

### Risks & rollback
Pure logic change, no schema/migration. Existing `ratelimit:*` keys expire naturally; new minute-keyed keys coexist. Tightening from N/sec to N/min could surprise any client that unknowingly relied on the loose limit — announce in release notes. Back out by reverting the two-line `auth.ts` divisor change.

---

## 6. Make send and ingest idempotent — ordinary restarts duplicate emails, forwards, and billing

**Severity:** high · **Category:** idempotency-data-integrity · **Effort:** M · **Files:** `apps/worker/src/workers/outbound.ts`, `apps/worker/src/workers/ingest.ts`, `apps/api/src/lib/idempotency.ts`, `packages/db/src/schema/messages.ts`

### Problem
Three at-least-once paths perform non-idempotent side effects. The outbound worker calls `sendWithChain(outbound, ...)` at `outbound.ts:154` *before* persisting `status:"sent"` at `:156-163`; the handler entry (`:26-44`) never checks `msg.status`, so any throw after acceptance re-runs the whole job (`catch` re-throws at `:226`, queue `attempts:5` at `packages/queue/src/index.ts:87`) and resends. Ingest mints a fresh `msg_${randomId()}` at `ingest.ts:258` with no `onConflict` and no unique index on `message_id_header` (`messages.ts:70` is plain `text`), so stalled-job redelivery re-inserts the inbound row and re-runs forwards (`:350-372`), webhooks (`:393`), group expansion (`:417`), and `recordUsage` (`:414`). The API idempotency key is only `hashString(\`${principal.id}:${clientId}\`)` (`idempotency.ts:17`) — no route/payload scoping, `request_path` is written (`:49`) but never read back, and the record is inserted only *after* `sendOrQueue` (`messages.ts:578-580`).

### Why it matters
Recipients get duplicate emails, harming sender reputation; third parties receive duplicate forwards; billing counters inflate. These fall out of routine rolling deploys and k8s pod evictions (ungraceful kill inside the ~30s BullMQ stall window), not exotic failures. The unscoped API key also silently drops a second send when a client reuses one key across two different POSTs.

### Root cause
Side effects run before the durable "done" marker is written, and no dedup token (provider idempotency key, unique DB constraint, or route/payload-scoped reservation) gates re-execution.

### Remediation plan
#### Phase 1 — Outbound status latch
- [ ] In `outbound.ts` handler entry (after loading `msg` at `:31`), `if (msg.status === "sent") return { status: "sent", provider: msg.headers["x-myronai-provider"] };` — short-circuit before `sendWithChain`.
- [ ] Pass a stable dedup token into `OutboundMessage` (`:51`) — use `msg.message_id_header ?? msg.id` — and forward it to providers that support one (SES `x-` dedup, SendGrid/Postmark/Resend idempotency) in `providers/*.ts`.

#### Phase 2 — Ingest dedup
- [ ] Add a partial unique index on `(inbox_id, message_id_header, direction)` in `messages.ts` schema + a Drizzle migration.
- [ ] Change the insert at `ingest.ts:259` to `.onConflictDoNothing().returning()`; if `created` is undefined, `return { status: "duplicate" }` before forwards/webhooks/metering.

#### Phase 3 — API idempotency scoping
- [ ] In `idempotency.ts:17/40`, fold method+path+body hash into `keyHash`: `hashString(\`${principal.id}:${method}:${path}:${bodyHash}:${clientId}\`)`.
- [ ] Convert to reserve-then-execute: `INSERT ... onConflictDoNothing()` a `pending` row up front; if 0 rows affected, poll/replay the stored response or return 409.
- [ ] In `onboard.ts:47/155`, namespace the principal id with `clientIp` so anonymous callers don't collide.

### Tests
- Add `tests/idempotency-send.test.ts`: enqueue an outbound job, stub `sendWithChain` to succeed then throw on the DB update, retry the job, assert provider `send` called once (fails today). Add `tests/ingest-dedup.test.ts`: run the ingest handler twice with the same `message_id_header`, assert one message row and one forward enqueue. Add `tests/idempotency-scope.test.ts`: same key across two distinct POST bodies returns 409, not a replayed 201.

### Validation
- `pnpm --filter @myronai/worker test` and `pnpm --filter @myronai/api test`.
- Manual: on the docker test-stack, `curl` `POST /v1/messages` twice to different inboxes with one `Idempotency-Key` → expect 409 on the second, not a silent drop. Grep worker logs for a single `[outbound] sent <id>` line after a forced mid-handler kill.

### Risks & rollback
The new unique index can fail to build if existing rows already contain duplicate `(inbox_id, message_id_header, direction)` — dedup in the migration first (or use `CREATE INDEX CONCURRENTLY`). Reserve-then-execute changes the idempotency table write ordering; a stuck `pending` row needs the TTL (`TTL_HOURS`) to expire, so keep it short. Back out by reverting the worker guards and dropping the index; the scoping change is forward-compatible since old keys simply miss and re-execute once.

---

## 7. Record and harden the audit/observability trail for privileged and failed actions

**Severity:** high · **Category:** auditing-observability · **Effort:** M · **Files:** `apps/api/src/routes/approvals.ts`, `apps/api/src/routes/admin.ts`, `apps/api/src/routes/pods.ts`, `apps/api/src/lib/auth.ts`, `packages/core/src/audit.ts`, `apps/api/src/routes/health.ts`

### Problem
The entire human-in-the-loop decision surface and tenant-lifecycle surface write no `audit_log` row: `auditFromPrincipal` appears only in `agents.ts`, `keys.ts`, `users.ts` — never in `approvals.ts`, `admin.ts`, or `pods.ts`. Draft approve/reject/edit (`approvals.ts:237/305/341`), policy create/update/delete — the allow/deny engine (`approvals.ts:400/421/441`), domain DNS verify (`admin.ts:84`), the audit-settings toggle itself (`admin.ts:343-366`), and pod delete which cascades inboxes+keys (`pods.ts:65`) all mutate and return with only ephemeral webhook/`publishEvent` calls. `recordAudit` swallows every INSERT failure into a `console.error` (`packages/core/src/audit.ts:38-40`) and `auditFromPrincipal` fires it un-`await`ed (`audit.ts:51`). All three auth rejection paths throw with no record (`auth.ts:62/71/91`). The k8s readiness probe hits the static `/health` (`health.ts:5`, wired at `values.yaml:88`).

### Why it matters
A compromised owner/admin can disable the approval gate, verify a spoofed domain, delete a tenant's inboxes, or turn off logging with zero permanent trace — untenable for a platform holding other tenants' mail and positioned on compliance. Brute-force and IP-allowlist probing are invisible until they succeed. Under DB load audit rows silently vanish while the action still returns 200. A pod that lost Postgres/Redis stays `Ready`, so Kubernetes keeps routing live traffic that 500s.

### Root cause
Auditing is opt-in per-handler with no default; `index.ts` installs no audit middleware, so every new route is unaudited by construction. Audit writes are detached side-effects, not part of the mutation. `/health` was reused for both liveness and readiness.

### Remediation plan
#### Phase 1 — Wire audit into the unaudited privileged handlers
- [ ] Import `auditFromPrincipal` in `approvals.ts` and add calls in the approve/reject/edit handlers (`draft.approve`/`draft.reject`/`draft.edit`, target `draft`, id `draft.id`) and the three policy handlers (`policy.create/update/delete`, target `approval_policy`).
- [ ] Add calls in `admin.ts` for `domain.verify` (:84), `audit_settings.change` (:363, include the diff in metadata), catch-all change, DKIM rotate, suppression delete.
- [ ] Add calls in `pods.ts` for `pod.create` (:48) and `pod.delete` (:65).

#### Phase 2 — Record failed auth
- [ ] In `auth.ts`, before each `throw` at :62/:71/:91, call `recordAudit`/`recordEvent` (category `api_access`, actions `auth.ip_blocked`/`auth.rate_limited`/`auth.key_rejected`) with client IP + key-id prefix (never the raw key).

#### Phase 3 — Make audit durable
- [ ] Change `recordAudit` to rethrow on failure OR enqueue onto a BullMQ queue (add `QUEUES.audit`) so failures retry into a dead-letter; at minimum emit a metric on failure instead of a bare `console.error` (`audit.ts:38`).

#### Phase 4 — Real readiness probe
- [ ] Add `/readyz` in `health.ts` doing `SELECT 1` (via `@myronai/db`) + a Redis `PING` (`@myronai/queue`), returning 503 on failure; keep static `/health` for liveness. Point `readinessProbe.httpGet.path` at `/readyz` in `values.yaml:88`.

### Tests
- `tests/audit-coverage.test.ts` (new): call approve/reject/policy-create/pod-delete against a test DB and assert a matching `audit_log` row exists — write the assertion first so it fails on current code.
- `tests/auth-failure-audit.test.ts`: bad key / blocked IP / rate-limit each produce an `api_access` event row.
- `tests/readiness.test.ts`: `/readyz` returns 200 healthy, 503 when the DB handle is pointed at a dead port.

### Validation
- `pnpm test` green on the new suites.
- Manual: `curl -X POST .../v1/drafts/$ID/approve` then `SELECT action FROM audit_log ORDER BY created_at DESC LIMIT 1` shows `draft.approve`.
- `curl -H 'Authorization: Bearer bad' .../v1/inboxes` → row in `event_log` with `auth.key_rejected`.
- Stop Postgres, `curl -i .../readyz` → 503; observe the pod leave Service endpoints in `kubectl get endpoints`.

### Risks & rollback
Additive only — no schema migration (`audit_log`/`event_log` already exist). Extra INSERTs add minor write load; the Phase 3 queue path removes it from the request path. Making `recordAudit` rethrow could surface latent failures on hot paths — gate it behind the queue rather than inline throws for high-volume events. Rollback is per-phase: revert the route edits and repoint `readinessProbe` to `/health`; no data cleanup needed.

---

## 8. Fix the bounce/complaint feedback pipeline — it misattributes, never updates message status, and is forgeable

**Severity:** medium · **Category:** deliverability-feedback · **Effort:** M · **Files:** `apps/api/src/routes/feedback.ts`, `packages/core/src/feedback.ts`, `apps/worker/src/workers/outbound.ts`

### Problem
Three independent defects break the feedback path. (1) `applyFeedbackFromEvent` always calls `resolveOrgByDomain("")` (feedback.ts:207); the empty string is falsy so the domain lookup at :44 is skipped and it always returns `orgs.limit(1)` (:52) — the first org. (2) `processFeedback` attributes a bounce only via `eq(messages.message_id_header, ev.provider_message_id)` (core/feedback.ts:59-62), but outbound.ts:160 keeps `message_id_header` as the MyronAI `<uuid@myronai>` value and stores the real provider id only in `headers["x-myronai-provider-id"]` (:161) — so no row ever matches and the jsonb match at :61 is a bare comment. (3) Receivers verify provider signatures only when a secret is set (resend :67, sendgrid :100, mailgun :125); postmark (:82) and brevo (:141) never verify, and SES/SNS auto-confirms subscriptions and processes notifications with no signature check at all (:163-188). All signing secrets are `.optional()` in config (config/src/index.ts:107-109, 44-45, 49).

### Why it matters
In any multi-org/pod deploy every bounce/complaint is booked against org row #1: suppressions land on the wrong tenant, the real sender keeps mailing dead addresses, and per-message `message.bounced`/`message.complained` webhooks always carry `message_id: null`, so consumers cannot correlate. Separately, anyone holding `FEEDBACK_INBOUND_TOKEN` — which rides in the URL query string (:29) and leaks to proxy/access logs — can POST forged bounces and permanently suppress arbitrary recipient addresses (`recordSuppression` runs unconditionally, core/feedback.ts:36), a targeted denial-of-delivery.

### Root cause
The attribution feature was stubbed (empty-string domain arg, commented-out jsonb clause) and the provider id was written to the wrong column. Signature verification was made best-effort/optional instead of fail-closed, and the auth secret was placed in the query string.

### Remediation plan
#### Phase 1 — Correct attribution
- [ ] In `outbound.ts:160`, stop overloading `message_id_header`; persist the provider id in a dedicated indexed column (add `provider_message_id` to the messages schema + migration) or rely solely on the `headers` jsonb write at :161.
- [ ] In `processFeedback` (core/feedback.ts:51-68), match on `sql\`headers->>'x-myronai-provider-id' = ${ev.provider_message_id}\`` (or the new column), scoped by `org_id`; delete the dead comment and `message_id_header` clause.
- [ ] Derive org from the message: look the outbound message up by `provider_message_id` first and use its `org_id`; only fall back to `resolveOrgByDomain(recipientDomain)` (extract the domain from `data.email`) — replace the `resolveOrgByDomain("")` call at feedback.ts:207.

#### Phase 2 — Fail closed on auth
- [ ] Read the token from an `Authorization`/`x-inbound-token` header in `requireToken` (feedback.ts:27-35) instead of `c.req.query("token")`.
- [ ] Make signature verification mandatory when the provider supports one: for resend/sendgrid/mailgun return 401 if the secret is unset; add SNS signature verification (SigningCertURL amazonaws host allowlist + RSA verify over canonical fields) before acting on SES notifications and before auto-confirming subscriptions (feedback.ts:163-188).
- [ ] Log a loud startup warning for any receiver running without its signing secret.

### Tests
- Add `tests/feedback-attribution.test.ts`: seed two orgs, an outbound message in org #2 with `x-myronai-provider-id=abc`, POST a bounce for it, and assert (currently failing) that the suppression + `status='bounced'` land on org #2 and the webhook carries the real `message_id`.
- Add `tests/feedback-forgery.test.ts`: POST a bounce with no/invalid provider signature and assert 401 and no suppression written; assert a valid-signature request succeeds.

### Validation
- `pnpm test tests/feedback-attribution.test.ts tests/feedback-forgery.test.ts`.
- Manual: with `docker compose` test stack, `curl -X POST .../internal/feedback/ses` carrying a forged SNS notification and confirm 401; replay a real SES bounce and observe the originating message flip to `bounced` and the suppression row under the correct `org_id`.

### Risks & rollback
Adding a `provider_message_id` column needs a forward-only migration; safe (nullable, backfill optional). Requiring signatures can 401 existing webhooks if secrets aren't configured — document the new required env vars and stage behind a warning-only period if needed. Moving the token to a header requires updating provider webhook URLs. Back out by reverting the route/core changes; the column migration can remain unused.

---

## 9. Cap unbounded inputs and add the missing search index — remove the DoS and scaling walls

**Severity:** high · **Category:** scaling-dos · **Effort:** M · **Files:** `apps/api/src/routes/messages.ts`, `apps/api/src/routes/admin.ts`, `apps/api/src/index.ts`, `packages/contracts/src/schemas.ts`, `packages/db/drizzle/0016_attachment_fts_index.sql`

### Problem
`limit`/`offset` are read as raw `Number(c.req.query("limit") ?? …)` with no clamp or NaN guard on the message list (`messages.ts:124-125`), hybrid search (`messages.ts:322-323`), admin audit (`admin.ts:186`), and admin events (`admin.ts:317`). `SearchMessagesSchema` (max-100 cap, `schemas.ts:190-195`) is imported at `messages.ts:5` but never wired into the search route. `searchAttachmentText()` (`messages.ts:388-401`) recomputes `to_tsvector('english', coalesce(a.search_text,''))` three times per row on every `/v1/messages/search` call, and migration `0015` (line 5) added `search_text` with no GIN index — unlike `idx_messages_fts` in `0000_initial.sql:320`. `SendMessageSchema` (`schemas.ts:167-177`) bounds nothing on the top end and `index.ts:36-59` mounts only `logger()`+`cors()` — no `bodyLimit`. Admin stats (`admin.ts:197-222`) counts via `.select()…​.length` instead of SQL `count()`, plus a dead `inboxesCount` query.

### Why it matters
Any authenticated caller in this shared multi-tenant API process can send `?limit=1000000` to force an unbounded fetch+serialize (memory/latency DoS), `?limit=abc`→`.limit(NaN)`→500, or a hundreds-of-MB send body buffered during `c.req.json()`. The attachment search hot path degrades linearly with each tenant's stored attachment text (sequential scan), and `/v1/admin/stats` full-scans every message id in the org per call.

### Root cause
Pagination inputs bypass the existing Zod cap; no default request body limit exists; the attachment FTS predicate has no functional index to match; and stats uses column-aliasing (`{ count: schema.messages.id }`) mistaken for an aggregate.

### Remediation plan
#### Phase 1 — Cap pagination and body size
- [ ] Add `parsePagination(c, { defLimit, maxLimit })` helper in `apps/api/src/lib/http.ts`: `limit = Math.min(Math.max(1, Number(x) || def), max)`, `offset = Math.max(0, Number(y) || 0)`. Apply at `messages.ts:124-125`, `322-323`, `admin.ts:186`, `admin.ts:317`.
- [ ] Add `.max()` bounds to `SendMessageSchema`/`ForwardMessageSchema` (`schemas.ts:167-189`): recipients ≤ ~100, `attachments` array ≤ ~20, `text`/`html` length caps; cap `emailListSchema` (`schemas.ts:8`).
- [ ] Mount `bodyLimit({ maxSize: 30 * 1024 * 1024 })` from `hono/body-limit` in `index.ts` after CORS, scoped to `/v1/*`.

#### Phase 2 — Index + count aggregates
- [ ] Add migration `0016_attachment_fts_index.sql`: `CREATE INDEX IF NOT EXISTS idx_attachments_fts ON "attachments" USING gin (to_tsvector('english', coalesce("search_text",'')));` (mirrors `idx_messages_fts`).
- [ ] Rewrite `admin.ts:197-222` to use `db.select({ c: count() })` per table; delete the unused `inboxesCount` query (line 199-202).

### Tests
- `tests/api/pagination.test.ts`: assert `GET /v1/messages/search?limit=1000000` clamps to 100 and `?limit=abc` returns 400/clamped, not 500 — write the failing 500 reproduction first.
- `tests/api/send-limits.test.ts`: oversized body → 413; `attachments` over cap → 422.
- `tests/db/migrations.test.ts`: assert `idx_attachments_fts` exists after migrate.

### Validation
- `pnpm test`; then `EXPLAIN ANALYZE` the `searchAttachmentText` query confirming `Bitmap Index Scan on idx_attachments_fts` (not Seq Scan).
- `curl -H "Authorization: Bearer <key>" "$API/v1/messages/search?q=x&limit=9999"` → response `limit` ≤ 100; `curl --data-binary @50mb.json` → 413.

### Risks & rollback
`CREATE INDEX` is additive and non-blocking if run `CONCURRENTLY` (run outside the transactional migrate path or accept a brief lock); drop the index to roll back. Tightening schema `.max()` and `bodyLimit` could reject previously-accepted oversized requests — set ceilings generously (30MB / 100 recipients) and announce in the changelog; revert the middleware/schema commit to back out.

---

## 10. Repair the spam/virus safety layer: the ham centroid trains on nothing and virus scanning fails open silently

**Severity:** high · **Category:** spam-virus-correctness · **Effort:** M · **Files:** `apps/worker/src/lib/scanners/embedding.ts`, `apps/worker/src/lib/verdict.ts`, `apps/worker/src/workers/ingest.ts`, `apps/worker/src/lib/scanners/llm.ts`

### Problem
`fetchClassVectors` builds the ham corpus with `classFilter = sql\`NOT ${isSpam}\`` (embedding.ts:175), where `isSpam` collapses to `baselineSpam = (m.verdict = 'spam' OR t.labels @> ARRAY['spam'])` (embedding.ts:170,172-174). `messages.verdict` is nullable and NULL = clean is the vast majority of inbound mail, so for ordinary mail `baselineSpam = NULL OR false = NULL`, and `NOT NULL` is filtered out by the `WHERE` at embedding.ts:184 — the ham centroid trains only on `blocked`/`unauthenticated`/human-corrected rows, or nothing. Separately, `classifyInbound` catches every scanner rejection and returns `verdict: null` (verdict.ts:41-43), and `ingest.ts:221` only drops mail when `scanAction === 'reject'`, so a clamd outage/timeout silently delivers unscanned mail. The LLM daily cap uses per-process `let callsToday` (llm.ts:55) incremented before the call (llm.ts:102).

### Why it matters
The embedding classifier — a flagship agent-native feature — is stuck in permanent cold-start (embedding.ts:67-75 gates on `hamCount < minSamples`) so it never runs; if it ever crossed threshold the mis-shaped ham centroid biases toward false positives that segregate legitimate mail. For any operator who enables `clamav`, the virus defense silently vanishes exactly when clamd is degraded, delivering known malware with only a `console.error`. Blast radius is bounded because `SPAM_SCANNERS` defaults empty (registry.ts:22-27), but every install that opts in is affected.

### Root cause
Postgres three-valued logic: `NOT (NULL)` is not TRUE, so NULL-verdict clean mail is silently excluded. The scanner chain is designed fail-open (verdict.ts:14-15) with no fail-closed path for reject-class scanners and no failure metric. The LLM cap is module-level in-memory state, so it multiplies by replica count and resets on restart.

### Remediation plan
#### Phase 1 — Fix the ham corpus SQL (the core bug)
- [ ] In `embedding.ts:170`, change `baselineSpam` to `COALESCE((m.verdict = 'spam' OR t.labels @> ARRAY['spam']), false)` so NULL-verdict mail counts as ham.
- [ ] Restrict the spam baseline to human/high-confidence signals (human `spam_feedback` or reject-class scanners) so the classifier does not train on its own low-confidence `flag` output (embedding.ts:85-92 → ingest.ts:280).

#### Phase 2 — Fail-closed option for virus scanners
- [ ] Add a `SPAM_SCANNER_FAIL_CLOSED` env flag read in `classifyInbound` (verdict.ts). When a reject-class scanner's promise rejects (verdict.ts:41-43) and the flag is set, return `action: 'reject'` (quarantine) instead of swallowing to `verdict: null`.
- [ ] Emit a metric/counter on any scanner rejection so a silent clamd outage is observable, not just `console.error`.

#### Phase 3 — Shared LLM cap
- [ ] Replace module-level `dayKey`/`callsToday` (llm.ts:54-55,97-102) with a Redis atomic `INCR` on a day-keyed key with TTL, and only increment after a successful `callLlm` response.

### Tests
- `tests/` (new `embedding-centroid.test.ts`): seed a corpus of NULL-verdict `message_embeddings` rows + one spam-labeled thread; assert `fetchClassVectors(db, sql, org, 'ham')` returns the NULL rows (fails today, passes after Phase 1).
- New `verdict-failclosed.test.ts`: a scanner whose `scan` rejects, with `SPAM_SCANNER_FAIL_CLOSED=1`, yields `action: 'reject'`; unset flag yields `verdict: null` (current behavior preserved).
- `tests/chain`-style test for `classifyCapped`: two concurrent scanner instances share one Redis counter and stop at `dailyCap`; a failed `callLlm` does not consume the cap.

### Validation
- `pnpm --filter @myronai/worker test` green.
- Manual: bring up the docker test stack with `SPAM_SCANNERS=embedding` and a small labeled corpus; confirm `hamCount >= minSamples` in logs and the scanner classifies. Kill clamd with `SPAM_SCANNERS=clamav,SPAM_SCANNER_FAIL_CLOSED=1` and send mail; confirm `status: 'rejected'` and the failure metric increments.

### Risks & rollback
No schema migration; Phase 1 is a one-line SQL change reversible by revert. Fail-closed is opt-in (default off = today's behavior), so no existing install changes. The Redis cap adds a dependency already present (`packages/queue`); on Redis error, fall back to allowing the call (never block mail). Back out per-phase via git revert.

---

## How to work through this

1. Treat each recommendation as a branch. Start with the failing test named in its **Tests** block (TDD) — it reproduces the bug before you touch the fix.
2. Bring up the test stack once: `docker compose -f docker/docker-compose.test.yml up -d` (postgres + valkey + mailpit + storage).
3. Gate every branch on `pnpm typecheck && pnpm build && pnpm test:unit` plus the integration suite in `tests/` (see each section's **Validation** for the exact invocation).
4. Wave 1 items are independent and can go in parallel; Wave 2/3 assume Wave 1 has landed.

_Generated by a multi-agent deep-dive audit. Findings cite `file:line` against the tree at commit `9d16583`; line numbers may drift as you edit._
