# MyronAI — Second-Pass Deep Dive: 10 New High-Impact Upgrades

> **Date:** 2026-07-17  
> **Scope:** Full monorepo, post-fix working tree (the 10 first-pass items from [AUDIT_RECOMMENDATIONS.md](AUDIT_RECOMMENDATIONS.md) are implemented; see its Fix Verification section).  
> **Method:** Multi-agent audit of 12 **under-explored** surfaces (SMTP-inbound, MCP server, TS/Py SDKs + CLI, web XSS/CSRF, better-auth/OAuth/session, DKIM/DNS/SRS/DMARC, S3 storage & attachments, config/Docker/Helm/k8s, housekeeping/retention, threading/search + remaining route authz, DB constraints/deletion/GDPR). Every candidate was **adversarially re-verified** and de-duplicated against the already-fixed 10. **65 findings verified, 56 confirmed-new.** A sample of the highest-impact items was hand-checked against source before publishing.

---

## Update log — 2026-07-17 (session 3)

This session landed four fixes against the items below (see each item's inline "Update" note for detail):

- **#1 — Fifth approval bypass (scheduled send): FULLY FIXED.** `evaluatePolicy` is now enforced at every draft-dispatch choke point — `POST /v1/drafts/:id/send`, plus scheduling via `POST /v1/inboxes/:id/drafts` and `PATCH /v1/drafts/:id` (deny → 403; require_approval → draft held as `pending_approval` + `approval_request`). A new pure helper `draftActionContext()` in `apps/api/src/lib/policy.ts` builds the policy context (including BCC recipients). The worker sweep now only ever sees policy-cleared drafts. Unit-tested in `tests/src/approval-invariant.test.ts`.
- **#4 — DKIM private keys: FULLY FIXED (Phase 1 response-redaction earlier + Phase 2 at-rest encryption this session).** AES-256-GCM encryption of DKIM signing keys, opt-in via `DKIM_ENCRYPTION_KEY`, self-describing envelope, tolerant of legacy plaintext. New `packages/core/src/crypto.ts` (`encryptSecret`/`decryptSecret`/`isEncryptedSecret`). Unit-tested in `tests/src/dkim-crypto.test.ts`.
- **First-pass #8 — Postmark/Brevo feedback receivers: signature/credential verification added** (Brevo HMAC-SHA256, Postmark HTTP Basic Auth — Postmark does not sign bodies), fail-closed when configured, back-compatible when unset. Tested in `tests/src/feedback-signatures.test.ts`. (See [AUDIT_RECOMMENDATIONS.md](AUDIT_RECOMMENDATIONS.md) item #8.)
- **First-pass #10 — scanner-failure signal now observable** via a greppable `[metric] scanner_failure …` structured log; reject-class promoted to a `Scanner` property. Tested in `tests/src/spam-metric.test.ts`. (See [AUDIT_RECOMMENDATIONS.md](AUDIT_RECOMMENDATIONS.md) item #10.)

**Objective check (authoritative, this session's integrate phase):** `pnpm typecheck` → 20/20 tasks pass; `pnpm test:unit` → **170 tests, 170 pass, 0 fail**. All new test files also verified green individually. No overstatement: these are the exact integration results.

---

## Update log — 2026-07-18 (session 4)

Closed **all remaining residual gaps** from both audits.

- **#3 — WebSocket cross-org residual: CLOSED.** `canSubscribeInbox` in `apps/api/src/lib/ws.ts` enforces the org boundary first for *all* principals — admin/owner sessions and org-wide keys can no longer subscribe to another org's inbox by id. Tested in `tests/src/ws-isolation.test.ts`.
- **#5 — Storage DMARC dangling rows: CLOSED.** Reaping a domain's DMARC blobs now deletes the `dmarc_reports` rows too (`reapDmarcReports`, `apps/api/src/lib/storage-gc.ts`) — no more row-without-blob. Tested in `tests/src/storage-lifecycle.test.ts`.
- **#7 — Attachment `storage_key` unique index: CLOSED.** `uniqueIndex("idx_attachments_storage_key")` + migration `0018` (defense-in-depth; the key already embeds a unique attachment id).
- **First-pass #6 — Ingest robustness: CLOSED.** Headerless mail now gets a deterministic synthetic `Message-ID` (`syntheticMessageId`) so redeliveries dedupe; the insert-before-forward loss window is closed with a `side_effects_done` latch + deterministic forward ids (migration `0019`) so a crash re-runs downstream at-least-once without double-forwarding. Pure helpers in `apps/worker/src/workers/ingest-dedup.ts`; tested in `tests/src/data-integrity.test.ts`.
- **First-pass #7 — Audit fail-closed: CLOSED.** `auditFromPrincipal` (`packages/core/src/audit.ts`) is now awaitable and propagates under `AUDIT_FAIL_CLOSED`; awaited at 19 privileged call sites (approvals/admin/pods/keys/agents/users). Tested in `tests/src/audit-failclosed.test.ts`.
- **First-pass #10 — spam self-training:** confirmed already closed by a prior fix (the ham/spam centroid trains on human feedback only). No action needed.

**Objective check (authoritative):** `pnpm typecheck` → 20/20; `pnpm test:unit` → **190 tests, 190 pass, 0 fail, clean process exit** (+20 tests this session). An integration bug found during the verify pass — a unit test importing `ingest.ts` opened a live Redis connection that hung the whole suite — was fixed by extracting the pure dedup helpers into `ingest-dedup.ts` (the test now targets the light module).

**Deliberately NOT done (documented tradeoffs, not open bugs):** `recordUsage` metering may double-count *one* message on a rare crash-recovery (over-count tolerable; double-*forwarding* is prevented); the object-storage orphan-scan reaper is skipped as YAGNI (delete paths reap at the source); Postmark stays Basic-Auth-only (it does not sign webhook bodies). **Behavioral integration tests for the HTTP+DB flows still require the docker stack** — the new tests cover the pure logic; the end-to-end flows are typecheck- and unit-verified, not yet stack-verified.

---

## What MyronAI is

MyronAI is a self-hosted, open-source agent-native email platform (an open alternative to AgentMail): it gives an AI agent a real, addressable email inbox — send/receive/search/forward, verification-code extraction, DKIM-signed outbound, inbound SMTP, and a human-in-the-loop approval gate as its headline differentiator. ~23k LOC TypeScript monorepo (Hono REST API, BullMQ workers, Drizzle/Postgres, Valkey/Redis, S3 storage, better-auth) plus TS and Python SDKs, an MCP server, a Vite/React Gmail-style SPA, Docker Compose, and a Helm chart. Multi-tenancy is modeled as 'pods' (pod_id on inboxes/domains/api_keys/webhooks); checkInboxAccess() is the HTTP isolation chokepoint.

## State of the codebase after the first-pass fixes

The first-pass 10 fixes closed the loudest holes on the *primary REST path*: webhook SSRF, four approval-gate bypasses, the HTTP read IDORs, key-mint role gate, rate limiting, send/ingest idempotency, audit trail, feedback attribution, pagination/FTS bounds, and the spam/virus safety layer. What remains is a consistent pattern: the same invariants those fixes established on the main HTTP handlers were NOT propagated to the *secondary planes*. Specifically — (1) a fifth approval-gate bypass survives via the scheduled-send/housekeeping path, which never re-checks draft.state; (2) the WebSocket /v1/stream realtime plane re-implements auth from scratch and skips both per-inbox scoping (cross-tenant live leak) and key-expiry; (3) tenant isolation has holes at *resource-creation* time (group/inbox/catch-all bindings don't verify the target domain/inbox belongs to the caller's org) that the read-path IDOR fixes don't cover; (4) the entire storage lifecycle is missing — store.delete() has zero callers, so no delete/retention path ever reclaims bytes (GDPR erasure impossible, unbounded S3 growth); (5) secret handling regresses on the DKIM plane (private keys serialized into an API response and stored plaintext); (6) unauthenticated inbound (DMARC gzip-bomb, open storage-sink) and the opt-in MCP HTTP transport are under-hardened; (7) both SDKs' flagship verification-code extractor is subtly broken; and (8) the shipped Docker/Helm web deployment can't reach /api/auth at all, so login is broken out of the box. Net: the core happy path is materially safer, but cross-plane isolation, data lifecycle/compliance, and 'does the shipped artifact even work' remain the live risk classes. Not in the top 10 but worth tracking: MCP Streamable-HTTP is unauthenticated + binds all interfaces + no Origin/DNS-rebinding protection (full agent-mailbox takeover when the opt-in transport is enabled — a strong honorable-mention that only misses the cut because it is non-default); containers run as root on the Compose path; retention deletes by threads.last_message_at (long-lived threads never purge); scheduled drafts strand in send_status='sending' on worker crash; admin can demote the org owner; embeddings backfill is dead code; Python SDK lacks thread-state/lists/webhooks/streaming parity; and there is no password-reset/email-verification flow wired.

---

## The 10 new recommendations at a glance

| # | Severity | Recommendation | Area |
|---|---|---|---|
| 1 | 🔴 Critical | [Fifth human-in-the-loop bypass: agent self-releases a held draft via scheduled send](#1-fifth-human-in-the-loop-bypass-agent-self-releases-a-held-draft-via-scheduled-send) | approval-authz-bypass |
| 2 | 🟠 High | [Cross-tenant inbound email hijack: inbox/group/catch-all bindings don't verify domain ownership](#2-cross-tenant-inbound-email-hijack-inbox-group-catch-all-bindings-don-t-verify-domain-ownership) | tenant-isolation |
| 3 | 🟠 High | [WebSocket /v1/stream leaks live mail cross-tenant and accepts expired keys](#3-websocket-v1-stream-leaks-live-mail-cross-tenant-and-accepts-expired-keys) | isolation |
| 4 | 🟠 High | [DKIM private signing keys exfiltrated through the domains API (and stored plaintext at rest)](#4-dkim-private-signing-keys-exfiltrated-through-the-domains-api-and-stored-plaintext-at-rest) | secret-exposure |
| 5 | 🟠 High | [Storage objects are never deleted: store.delete() has zero callers (GDPR erasure impossible, unbounded S3 growth)](#5-storage-objects-are-never-deleted-store-delete-has-zero-callers-gdpr-erasure-impossible-unbounded-s3-growth) | data-lifecycle |
| 6 | 🟠 High | [Unauthenticated DMARC gzip-bomb OOM-kills the ingest worker (whole-deployment DoS)](#6-unauthenticated-dmarc-gzip-bomb-oom-kills-the-ingest-worker-whole-deployment-dos) | dos |
| 7 | 🟠 High | [Attachment storage key omits the attachment id — same-named/unnamed parts silently overwrite each other](#7-attachment-storage-key-omits-the-attachment-id-same-named-unnamed-parts-silently-overwrite-each-other) | data-loss |
| 8 | 🟠 High | [Thread mutation and spam-training endpoints require only messages:read](#8-thread-mutation-and-spam-training-endpoints-require-only-messages-read) | authorization |
| 9 | 🟠 High | [Flagship verification-code extraction is broken in both SDKs](#9-flagship-verification-code-extraction-is-broken-in-both-sdks) | correctness |
| 10 | 🟠 High | [Shipped Docker/Helm deployment can't reach /api/auth — login, session, and OAuth are broken out of the box](#10-shipped-docker-helm-deployment-can-t-reach-api-auth-login-session-and-oauth-are-broken-out-of-the-box) | session-oauth |

### Suggested sequencing

Ranked by impact; grouped into themes. As with the first pass, each is a mostly self-contained diff.

- **Wave 1 — security ship-stoppers:** #1 scheduled-send approval bypass, #2 inbound-email hijack (no domain-ownership check), #3 WebSocket cross-tenant leak, #4 DKIM private-key exfiltration, #8 under-scoped thread/spam-training endpoints. These defeat the same isolation/approval promises the first pass restored.
- **Wave 2 — data integrity & availability:** #5 storage objects never deleted (GDPR + unbounded S3), #6 DMARC gzip-bomb OOM DoS, #7 attachment storage-key collision (silent data loss).
- **Wave 3 — broken flagship UX & deploy:** #9 `waitForCode` broken in both SDKs, #10 login/session/OAuth unreachable in the shipped Docker/Helm deploy. Adoption blockers — arguably do #10 first for anyone actually deploying.

Each section is self-contained: problem, why it matters, root cause, phased task checklist, failing-test-first tests, validation commands, and rollback notes.

---

## 1. Fifth human-in-the-loop bypass: agent self-releases a held draft via scheduled send

**Severity:** critical · **Category:** approval-authz-bypass · **Effort:** S · **Files:** `apps/api/src/routes/approvals.ts`, `apps/worker/src/workers/housekeeping.ts`

> ### ✅ FULLY FIXED — Update (2026-07-17)
> The residual send-without-approval hole is **closed**. Rather than only guarding `draft.state` at the two choke points the plan named, the fix enforces `evaluatePolicy` at **every draft-dispatch choke point**: `POST /v1/drafts/:id/send`, and scheduling via `POST /v1/inboxes/:id/drafts` and `PATCH /v1/drafts/:id`. A `deny` verdict returns 403; a `require_approval` verdict holds the draft as `pending_approval` and writes an `approval_request` instead of scheduling it. A new pure helper `draftActionContext()` in `apps/api/src/lib/policy.ts` assembles the policy-evaluation context — including BCC recipients — so the scheduled-send path evaluates the same rules as the direct-send path. The `sweepScheduledDrafts()` worker sweep therefore only ever sees policy-cleared drafts. Verified with `tests/src/approval-invariant.test.ts`. The original problem/remediation write-up is retained below for reference.

### Problem
When `evaluatePolicy` returns `require_approval`, the held send is persisted as a `drafts` row with `state: "pending_approval"` (`messages.ts:746`) plus a `pending` `approval_requests` row. `PATCH /v1/drafts/:id` (`approvals.ts:159-200`) is gated only by `requireScope("drafts:create")` + `checkInboxAccess`; when `body.send_at` is a future date it unconditionally sets `scheduleUpdate = { send_at: at, send_status: "scheduled" }` (`approvals.ts:181`) with no check on `draft.state`. `sweepScheduledDrafts()` (`housekeeping.ts:22-25`) selects due drafts by `and(eq(send_status,"scheduled"), lt(send_at, now))` with **no** state predicate, builds the outbound message, enqueues to `QUEUES.outbound` (`housekeeping.ts:86`) with no `evaluatePolicy` re-check, and sets `state: "sent"` (`housekeeping.ts:88`) — never touching the linked `approval_request`.

### Why it matters
The default `agent` role preset (`scopes.ts:92-106`) intentionally omits `messages:send` but includes `drafts:create` + `drafts:read`. That is exactly the principal the approval gate is meant to constrain. Such an agent can PATCH `send_at = now+2s` onto its own `pending_approval` draft and, within one 60s housekeeping tick, have the sweep dispatch the email with zero human approval. The `approval_request` stays `status: "pending"` forever — invisible in the approvals queue, no audit trail. This defeats the product's headline differentiator with the lowest-privilege credential, and is distinct from the four bypasses fixed under recommendation #2 (`AUDIT_RECOMMENDATIONS.md` never mentions `send_at` or the scheduled-send path).

### Root cause
Two independent controls both trust `send_status` as the sole dispatch signal and never consult `draft.state`. The PATCH handler lets any `drafts:create` holder flip a held draft into the scheduled-dispatch pipeline; the sweep dispatches anything scheduled regardless of approval state. Note the sibling `POST /v1/drafts/:id/send` (`approvals.ts:222`) already guards with `if (draft.state !== "draft") throw` — the PATCH path simply lacks the equivalent.

### Remediation plan
#### Phase 1 — Gate the PATCH scheduling path
- [ ] In `approvals.ts` PATCH handler (around line 175), before building `scheduleUpdate`, reject scheduling on a held draft: `if (body.send_at !== undefined && draft.state !== "draft") throw Errors.conflict(\`Cannot schedule a draft in state ${draft.state}\`)`. This mirrors the `/send` guard at line 222.

#### Phase 2 — Defense-in-depth in the sweep
- [ ] In `sweepScheduledDrafts()` (`housekeeping.ts:25`), add `eq(schema.drafts.state, "draft")` to the WHERE `and(...)` so a `pending_approval`/`rejected`/`expired` draft can never be dispatched no matter how `send_status` got set.

#### Phase 3 — Belt on create
- [ ] Confirm `POST /v1/inboxes/:id/drafts` (`approvals.ts:149`) always inserts `state: "draft"` (it does), so `send_at` on create stays safe — no change needed, note in review.

### Tests
- Add to `tests/src/audit-fixes.test.ts` (TDD, failing-case first): create a `pending_approval` draft, call `PATCH /v1/drafts/:id` with future `send_at` using an `agent`-preset key → assert HTTP 409 and `send_status` unchanged (`null`).
- Unit-test `sweepScheduledDrafts`: seed a `pending_approval` draft with `send_status="scheduled"`, `send_at` in the past → assert `sent === 0`, no `messages` row inserted, `approval_request` still `pending`.

### Validation
- `pnpm --filter @myronai/tests test` (or `pnpm test`) green.
- Manual: with an `agent` key, POST a send that policy holds → PATCH `send_at` → wait 60s → confirm no outbound message and approval still `pending`.

### Risks & rollback
No schema/migration change — pure predicate/guard additions, low risk. A legitimate scheduled-send on an unheld (`state="draft"`) draft is unaffected. Rollback is reverting the two guards.

---

All findings confirmed. Writing the section.

## 2. Cross-tenant inbound email hijack: inbox/group/catch-all bindings don't verify domain ownership

**Severity:** high · **Category:** tenant-isolation · **Effort:** S · **Files:** `apps/api/src/routes/inboxes.ts`, `apps/api/src/routes/groups.ts`, `apps/api/src/routes/admin.ts`, `packages/core/src/routing.ts`

### Problem
Three resource-creation handlers bind an inbound address without proving the caller's org owns the target domain/inbox. In `POST /v1/inboxes`, the `body.domain_id` branch queries `db.select().from(schema.domains).where(eq(schema.domains.id, body.domain_id))` with **no** `org_id` predicate (inboxes.ts:105) — in direct contrast to the else-branch two lines down which correctly filters `eq(schema.domains.org_id, p.org_id)` (inboxes.ts:110-113). `POST /v1/admin/groups` accepts free-form `email_address: z.string().email()` (groups.ts:52) fully decoupled from `domain_id` and inserts an inbox + primary alias with that address unchecked (groups.ts:63-87). `POST /v1/admin/domains/:id/catch-all` sets `catch_all_inbox_id: body.inbox_id` (admin.ts:393) validated only as `z.string().nullable()` — the domain UPDATE is org-scoped but the target inbox id is never org-validated.

### Why it matters
`resolveInbox` (routing.ts:27-79) matches `inboxes.email_address` (line 34) and `mailbox_aliases.email_address` (line 43) **globally**, primary/alias winning over catch-all — no org scope anywhere. On a shared multi-tenant deployment where victim org B's MX points at the instance, an owner/admin of org A can register `ceo@orgB-domain.com` (if not yet taken) and silently intercept all inbound mail for it: password resets, 2FA/verification codes, private correspondence. For an email-identity product this is a catastrophic confidentiality break. The catch-all path additionally lets org A divert its own unrouted mail into org B's mailbox (content injection) or blackhole it.

### Root cause
Address→inbox binding is enforced only by a global `UNIQUE` constraint on `email_address`, which is org-agnostic. The creation handlers trust attacker-supplied `domain_id`/`email_address`/`inbox_id` without asserting org ownership, and the read/route path (`resolveInbox`) has no org filter to compensate.

### Remediation plan
#### Phase 1 — Org-scope the three creation binds
- [ ] `inboxes.ts:104-106`: change the `body.domain_id` lookup to `and(eq(schema.domains.id, body.domain_id), eq(schema.domains.org_id, p.org_id))`; throw `Errors.notFound("Domain not found")` when absent.
- [ ] `groups.ts` POST handler: after validation, load the domain via `and(eq(domains.id, body.domain_id), eq(domains.org_id, p.org_id))`, 404 if missing; assert `body.email_address.toLowerCase().split("@")[1] === domain.name` before the inbox/alias inserts (groups.ts:69-87), else `Errors.validation`.
- [ ] `admin.ts` catch-all handler: before the UPDATE (admin.ts:388-397), when `body.inbox_id` is non-null load the inbox and assert `inbox.org_id === p.org_id` and `inbox.domain_id === id`; else `Errors.notFound`.

#### Phase 2 — Defense in depth
- [ ] Optionally gate binding on domain verification (`spf_ok`/`dkim_ok` in schema/domains.ts:23-24) so unverified domains can't claim addresses.

### Tests
- Add to `tests/src/audit-fixes.test.ts` (failing-case-first): org A creates a domain; org B calls `POST /v1/inboxes` with A's `domain_id` → expect 404, no inbox row. Same for `POST /v1/admin/groups` with `email_address` on A's domain, and `POST /v1/admin/domains/:id/catch-all` with an inbox_id owned by A → 404. Add a passing case: same-org bind still 201.

### Validation
- `pnpm --filter tests test` (or the repo's test runner) green.
- Manual: two seeded orgs; curl each cross-tenant creation with the other org's ids and confirm 404 plus no rows written (`select org_id from inboxes where email_address=...`).

### Risks & rollback
Pure predicate/validation additions — no migration, no schema change. Risk: legitimate flows that relied on the org-less `domain_id` lookup break; mitigated because the else-branch already org-scopes, so correct callers pass their own domain. Roll back by reverting the handler diffs.

---

I have everything confirmed. Writing the section.

## 3. WebSocket /v1/stream leaks live mail cross-tenant and accepts expired keys

**Severity:** high · **Category:** isolation · **Effort:** M · **Files:** `apps/api/src/lib/ws.ts`, `apps/api/src/lib/auth.ts`

### Problem
In `wireUp()` the session branch (`ws.ts:126-134`) sets only `orgId` and leaves `inboxIds` (`ws.ts:75`) and `podInboxSet` (`ws.ts:78`) `null`. The subscribe gate `if (inboxIds !== null && !inboxIds.includes(msg.inbox_id))` (`ws.ts:92`) and pod gate (`ws.ts:96`) are both skipped when null, so `await sub.subscribe(\`inbox:${msg.inbox_id}\`)` (`ws.ts:100`) runs for any inbox id with no org or membership check. Separately, `authorize()`'s key branch returns `!!rows[0] && !rows[0].revoked_at` (`ws.ts:56`) with no `expires_at` check, unlike `resolveApiKey` at `auth.ts:151`.

### Why it matters
Any authenticated human session — including a low-privilege member — can subscribe to `inbox:<arbitrary_id>` in any pod or org and receive live `message.received/sent/delivered` events whose payload carries `from`, `to`, `subject`, `verdict`, and a 140-char body snippet (`ingest.ts:390-397`). Because Redis channels are global and not org-namespaced (`events.ts:9-10`), this is a cross-tenant confidentiality breach of live email. Members also over-receive via the `org:${orgId}` subscription (`ws.ts:135`), which has no inbox filter for sessions, defeating the per-member `inbox_ids` allowlist that `resolveSession()` computes (`auth.ts:222-281`). Expired API keys keep a working live feed until manually revoked.

### Root cause
The WS plane re-implements auth independently and never computes the session's visible inbox set (the careful `resolveSession` logic at `auth.ts:205-289` is HTTP-only), and its key authorizer omits the expiry check present on the HTTP path.

### Remediation plan
#### Phase 1 — Fix expired-key acceptance
- [ ] In `authorize()` (`ws.ts:52-64`), key branch, reject when `rows[0].expires_at && rows[0].expires_at < new Date()` — mirror `auth.ts:151`.
- [ ] In `wireUp()`'s key branch (`ws.ts:112-125`), after fetching `k`, bail (close 4001) when `k.expires_at` is past so an expired key never subscribes.

#### Phase 2 — Scope session subscriptions
- [ ] Extract the member inbox computation (`auth.ts:222-281`) into an exported helper `computeVisibleInboxIds(orgId, userId, role)` returning `string[] | null` (null only for admin/owner), reused by `resolveSession`.
- [ ] In `wireUp()`'s session branch (`ws.ts:126-134`), call the helper and assign the result to `inboxIds` so the gate at `ws.ts:92` enforces it; keep `null` only for admin/owner.
- [ ] Fail closed: if `orgId` or the inbox set cannot be resolved, close the socket (4001) instead of subscribing to `org:` (`ws.ts:135`).
- [ ] For non-admin sessions, apply an inbox filter on the `org:` fan-out (extend the `ws.ts:154` guard) so members don't see other inboxes' events via the org channel.

### Tests
- Add to `tests/src/audit-fixes.test.ts`: member session subscribing to a foreign-org `inbox_id` receives an `{type:"error"}` and no `message.received` — assert failing first. Admin/owner still receive their org's events. A session subscribing to an in-org inbox NOT in its computed set is rejected.
- Expired-key test: seed a key with `expires_at` in the past; assert `authorize()` returns false and the upgrade closes 4001.

### Validation
- `pnpm --filter @myronai/tests test` green.
- Manual: open `wscat -c 'ws://localhost:PORT/v1/stream?session=<member_token>'`, send `{"type":"subscribe","inbox_id":"<other-org-inbox>"}`, confirm an error and no leaked payload; repeat with `?ticket=<expired_key>` and confirm 4001.

### Risks & rollback
No schema/migration change; pure auth-tightening in one file plus one extracted helper. Risk: a legitimate member previously (accidentally) receiving events may now be gated — acceptable, matches HTTP behavior. Roll back by reverting the two `ws.ts` edits; the extracted helper is inert unless called.

---

I have all I need. Writing the section.

## 4. DKIM private signing keys exfiltrated through the domains API (and stored plaintext at rest)

**Severity:** high · **Category:** secret-exposure · **Effort:** M · **Files:** `apps/api/src/routes/admin.ts`, `packages/db/src/schema/domains.ts`, `apps/worker/src/workers/outbound.ts`, `packages/config/src/index.ts`

> ### ✅ FULLY FIXED — Update (2026-07-17)
> **Phase 1 (stop leaking keys over the API)** landed earlier — the domain read/create/rotate responses are projected/redacted so private keys are no longer serialized.
> **Phase 2 (encrypt at rest)** landed this session: AES-256-GCM encryption of DKIM signing keys, **opt-in via a new `DKIM_ENCRYPTION_KEY` env var and fully back-compatible.** New module `packages/core/src/crypto.ts` exports `encryptSecret`/`decryptSecret`/`isEncryptedSecret` with a self-describing, versioned envelope (`gcmv1:<b64 nonce>:<b64 ciphertext>:<b64 tag>`, random 96-bit nonce + GCM auth tag). The key is read at call time and must decode to exactly 32 bytes or a clear error is thrown. `encryptSecret` is a **passthrough when the key is unset** (identical to prior behavior); `decryptSecret` tolerates both shapes — `gcmv1:` values are decrypted, non-prefixed legacy plaintext is returned unchanged. Wiring: admin create/rotate encrypt on write (rotate normalizes the previous key via `encryptSecret(decryptSecret(...))` to avoid double-encryption); `apps/worker/src/workers/outbound.ts` decrypts at sign time. No data-migration/backfill (deliberate — enabling the key encrypts only new create/rotate writes; existing plaintext rows keep signing via the decrypt passthrough). Verified with `tests/src/dkim-crypto.test.ts` (4/4). The original write-up is retained below.

### Problem
`GET /v1/admin/domains` runs `db.select().from(schema.domains)` with no column projection and returns the rows verbatim as `{ items: rows, total }` (admin.ts:33-42). Those rows carry `dkim_private_key` and `dkim_previous_private_key` (domains.ts:14,18) — full PEM PKCS8 RSA signing keys — so every in-scope domain's private key is serialized into the JSON. The endpoint is gated only by `requireScope("domains:manage")` (admin.ts:29), a normal grantable API-key scope, so an AI agent holding that scope reads them. Those columns are plain `text(...)` with no encryption anywhere on the DKIM path (only `BETTER_AUTH_SECRET`/`SRS_SECRET` exist in config; no encrypt/decrypt wrapper — confirmed by grep).

### Why it matters
With a domain's DKIM private key an attacker forges valid DKIM signatures for that domain indefinitely — full email impersonation that passes DMARC, undetectable until the selector is rotated. The GET response also pushes keys into the SPA and any intermediary logs/proxies. The at-rest plaintext means any DB snapshot, replica dump, or read-only DB access exposes every domain's key. Blast radius: every domain in the caller's org/pod.

### Root cause
Two gaps: (1) no response projection — the create/list handlers return whole domain rows including secret columns; (2) secrets stored as plaintext `text` columns with no envelope/app-level encryption.

### Remediation plan
#### Phase 1 — Stop leaking keys over the API (ship first)
- [ ] In `GET /v1/admin/domains` (admin.ts:33), replace `.select()` with an explicit column projection that omits `dkim_private_key`, `dkim_previous_private_key` (and, for hygiene, `dkim_public_key` is fine to keep). Return only public/DNS material.
- [ ] In `POST /v1/admin/domains` (admin.ts:68-81), stop spreading `...created!`; build an explicit response object (id, name, selectors, public keys, `dns_records`) that excludes private keys. Same for the rotate response (admin.ts:486+) — it already returns selectors only; verify no private field leaks.
- [ ] Remove `dkim_private_key` from `DomainSchema` (contracts/src/schemas.ts:75) so the public contract no longer advertises it.
- [ ] Add a shared `redactDomain(row)` helper in admin.ts and route all domain read responses through it.

#### Phase 2 — Encrypt at rest (defense-in-depth)
- [ ] Add `DKIM_ENCRYPTION_KEY` (32-byte base64) to `packages/config/src/index.ts`; add an AES-256-GCM `encryptSecret/decryptSecret` pair in `packages/core` storing `nonce:ciphertext:tag`.
- [ ] Encrypt at write in admin.ts:74 (create) and :468,473 (rotate); decrypt only in `apps/worker/src/workers/outbound.ts:71` at sign time.
- [ ] Migration to re-encrypt existing rows (backfill script); tolerate both formats during rollout via a version prefix.

### Tests
- Add to `tests/src/audit-fixes.test.ts`: assert `GET /v1/admin/domains` JSON has no `dkim_private_key`/`dkim_previous_private_key` key on any item (failing-first against current code), and that POST create + rotate responses omit them.
- Unit test `encryptSecret`/`decryptSecret` round-trips and that a ciphertext column never equals the PEM.

### Validation
- `curl -H "Authorization: Bearer <domains:manage key>" .../v1/admin/domains | grep -c PRIVATE` must return 0.
- `psql -c "select dkim_private_key from domains limit 1"` shows ciphertext (Phase 2); send a real message and confirm DKIM still verifies via `outbound.ts` signer.

### Risks & rollback
Phase 1 is response-shape-only — low risk; any client relying on the leaked key (there should be none) breaks, which is the point. Phase 2 carries migration risk: an encryption bug silently breaks all outbound DKIM signing. Mitigate with the dual-format read path and a staged backfill; rollback by keeping the plaintext-tolerant decrypt branch until every row is confirmed re-encrypted. Rotate all keys ever stored plaintext after Phase 2 lands.

---

## 5. Storage objects are never deleted: store.delete() has zero callers (GDPR erasure impossible, unbounded S3 growth)

**Severity:** high · **Category:** data-lifecycle · **Effort:** M · **Files:** `packages/storage/src/index.ts`, `apps/api/src/routes/messages.ts`, `apps/api/src/routes/inboxes.ts`, `apps/api/src/routes/pods.ts`, `apps/worker/src/workers/housekeeping.ts`

### Problem
`ObjectStore.delete(key)` is declared (`packages/storage/src/index.ts:15`) and implemented for S3 (`:95` `DeleteObjectCommand`) and local FS (`:123` `unlink`), but has **zero callers** — grep of `apps/*/src` and `packages/*/src` returns only `.put()`/`.get()` usages (`messages.ts:455/500/545/957`). Every deletion path drops only DB rows: `messages.ts:607` (message), `messages.ts:620` (thread hard-delete), `inboxes.ts:170` (inbox), `pods.ts:68` (pod), and the retention sweep `sweepMessageRetention` (`housekeeping.ts:124-127`, `144-148`). Storage keys live solely on those rows — `messages.raw_eml_ref` (`schema/messages.ts:63`), `attachments.storage_key` (`:98`, notNull), `dmarc_reports.raw_xml_ref` (`schema/dmarc.ts:26`) — so once FK cascade fires (`messages.ts:49/94`) the keys are gone and the blobs are orphaned and unenumerable.

### Why it matters
For a privacy-positioned, self-hosted email platform that advertises `retention_days`, right-to-erasure is physically impossible: `DELETE /v1/messages/:id`, inbox/pod deletion, and retention expiry all leave the complete raw EML (full message + PII + attachment bytes) plus DMARC XML in S3/MinIO forever. Two consequences: (1) legal/compliance exposure — "delete" does not delete content bytes; (2) monotonic, unreclaimable object-storage growth toward quota/cost exhaustion. Affects every operator and every end user who requests deletion.

### Root cause
FK `ON DELETE CASCADE` runs inside Postgres and cannot reach object storage. No delete path collects the storage keys before cascading, and `store.delete()` was implemented but never wired in.

### Remediation plan
#### Phase 1 — Shared key-reaping helper
- [ ] Add `deleteStorageForMessages(messageIds: string[])` in a new `apps/api/src/lib/storage-gc.ts` (or `packages/core`): SELECT `raw_eml_ref` from `messages` and `storage_key` from `attachments` for the given ids, then `await getStore().delete(k)` each (best-effort, `.catch()` logged). `LocalStore.delete` already ignores missing; make S3 tolerate `NoSuchKey`.
- [ ] Add `deleteStorageForThreads(threadIds)` / `deleteStorageForInboxes(inboxIds)` that resolve to message ids first.

#### Phase 2 — Wire into delete handlers (keys BEFORE cascade)
- [ ] `messages.ts:607` — call `deleteStorageForMessages([msg.id])` before `db.delete(schema.messages)`.
- [ ] `messages.ts:620` (hard thread delete) — `deleteStorageForThreads([thread.id])` before delete.
- [ ] `inboxes.ts:170` and `pods.ts:68` — reap message + DMARC-report storage keys before the cascade.

#### Phase 3 — Retention sweep + DMARC + backstop
- [ ] `housekeeping.ts:124-127` and `:144-148` — before each `db.delete(schema.threads)`, resolve affected thread ids → message ids and reap storage; keep the sweep best-effort (never throw).
- [ ] Include `dmarc_reports.raw_xml_ref` in the relevant paths.
- [ ] Add an orphan-reaper housekeeping pass as a safety net for pre-existing orphans, and document a bucket lifecycle policy in the Helm chart as defense-in-depth.

### Tests
- Extend `tests/src/audit-fixes.test.ts`: put a blob, create a message + attachment referencing its key, `DELETE /v1/messages/:id`, then assert `getStore().get(key)` throws (object gone). Add a `sweepMessageRetention` test that seeds a past-cutoff thread and asserts its EML/attachment keys are removed. Write the assertions first (they should fail against current code).

### Validation
- `pnpm --filter tests test` (new cases green).
- Manual: `curl -X DELETE .../v1/messages/:id`, then confirm the object is gone from MinIO (`mc ls` / local `data/storage`).

### Risks & rollback
Low compat risk — additive, no migration. Main risk is a slow S3 delete stalling a request; mitigate with best-effort `.catch()` and batching. Rollback: remove the helper calls; DB behavior is unchanged.

---

## 6. Unauthenticated DMARC gzip-bomb OOM-kills the ingest worker (whole-deployment DoS)

**Severity:** high · **Category:** dos · **Effort:** S · **Files:** `packages/core/src/dmarc.ts`, `apps/worker/src/workers/ingest.ts`

### Problem
`parseDmarcReport()` detects gzip magic bytes `1f 8b` and calls `gunzipSync(buf)` with no `maxOutputLength` option and no prior raw-size check (`dmarc.ts:43-44`). It is invoked as `parseDmarcReport(att.content)` inside the attachment loop for any message that trips the DMARC heuristic (`ingest.ts:66-67`). That heuristic (`ingest.ts:49-60`) matches on attacker-controlled filename (`/dmarc/`, `.xml.gz`, `.xml`) or content-type (`application/gzip`, `application/x-gzip`), and the only precondition is `resolveInbox(toAddress)` returning any inbox (`ingest.ts:143-145`).

### Why it matters
Inbound is capped at 30MB (`smtp-inbound/src/index.ts:30`), so a ~22MB gzip bomb decompresses to 20GB+ in one synchronous `Buffer` allocation. `gunzipSync` blocks the event loop and OOM-kills the ingest worker. This is unauthenticated and remote — anyone who can email any inbox in the deployment. With `concurrency: 8` (`ingest.ts:443`) and repeated sends, the shared multi-tenant ingest pipeline stays down; all inbound mail for every pod stops.

### Root cause
Node's default zlib `maxOutputLength` is `buffer.constants.MAX_LENGTH` (effectively unbounded on this runtime), and the code never overrides it or size-checks the compressed input before decompressing. DMARC aggregate reports are small (KB–low-MB), so the unbounded path serves no legitimate case.

### Remediation plan
#### Phase 1 — Bound the decompression
- [ ] In `dmarc.ts`, add a constant `const MAX_DMARC_INFLATED = 20 * 1024 * 1024;`.
- [ ] Before decompressing at `dmarc.ts:44`, reject oversized compressed input: `if (gzipped && buf.length > MAX_DMARC_INFLATED) return null;` (a gzip larger than the inflate cap can't be a real report).
- [ ] Change the gunzip call to `gunzipSync(buf, { maxOutputLength: MAX_DMARC_INFLATED })`. Node throws `RangeError` past the cap; the existing `try/catch` at `dmarc.ts:40-47` already returns `null`, so no new error handling is needed.

#### Phase 2 — Avoid event-loop blocking (optional hardening)
- [ ] Convert `parseDmarcReport` to async using `promisify(gunzip)` with the same `maxOutputLength`, and `await` it at `ingest.ts:67`. Keeps the worker responsive during decompression even for legitimate multi-MB reports.

### Tests
- Add to `tests/src/audit-fixes.test.ts`: a failing-case-first test that builds a gzip bomb (`gzipSync(Buffer.alloc(200 * 1024 * 1024))`, ~200KB compressed) and asserts `parseDmarcReport(bomb)` returns `null` promptly rather than allocating GBs / throwing OOM.
- Add a positive test: a real gzipped aggregate-report XML fixture still parses to a `ParsedDmarcReport` (guards against the cap being set too low).

### Validation
- `pnpm --filter @myronai/tests test` (or the repo test command) — new bomb test passes, existing DMARC parse tests still green.
- Manual: `node -e 'const {gzipSync}=require("zlib");require("fs").writeFileSync("bomb.gz",gzipSync(Buffer.alloc(2e8)))'`, email it as a `.xml.gz` attachment to any inbox, confirm the ingest worker logs a non-DMARC fall-through and stays alive (RSS flat, no restart).

### Risks & rollback
Behavioral-only, no schema/migration. Sole risk: a legitimate report exceeding 20MB inflated would now be skipped (falls through to normal routing, not lost) — real aggregate reports are far smaller, so raise the constant if a genuine case appears. Rollback is reverting the two-line `dmarc.ts` change.

---

All confirmed. Here is the section.

## 7. Attachment storage key omits the attachment id — same-named/unnamed parts silently overwrite each other

**Severity:** high · **Category:** data-loss · **Effort:** S · **Files:** `apps/worker/src/workers/ingest.ts`, `apps/api/src/routes/messages.ts`, `packages/db/src/schema/messages.ts`

### Problem
The object storage key for an attachment is derived only from the message id plus a sanitized filename. On ingest, `ingest.ts:314` computes `const storageKey = \`attachments/${id}/${safeName}\``, where `safeName` defaults to the literal `"attachment"` for unnamed parts (`ingest.ts:313`). On send, `messages.ts:970` does the same: `\`attachments/${id}/${att.filename}\``. The per-attachment PK `att_${randomId()...}` is generated (`ingest.ts:320`, `messages.ts:973`) but never enters the key, and the `attachments` table has a PK on `id` only — no uniqueness on `storage_key` or `(message_id, filename)` (`schema/messages.ts:90-105`).

### Why it matters
A single message carrying two attachments with the same filename — or two unnamed MIME parts, which both collapse to `attachments/${id}/attachment` — produces two identical `store.put()` calls. The second silently overwrites the first object while two distinct DB rows persist, both pointing at the same `storage_key`. Reads by key (`messages.ts:500`, `messages.ts:545` download; `outbound.ts:77` re-attach on forward/send) then return the last-written bytes for both rows. This is routine inbound mail (repeated `image001.png` inline images, multiple unnamed parts), so it is silent, permanent, unrecoverable data loss plus an integrity violation: downloading attachment A serves B's content, and forwards re-attach the wrong file. No error is surfaced to anyone.

### Root cause
The storage key is not unique per attachment. It is built from message-scoped, attacker-influenced inputs (message id + filename) instead of the already-generated, globally-unique attachment id.

### Remediation plan
#### Phase 1 — Make the key unique per attachment
- [ ] In `ingest.ts` (loop at line 308), generate the attachment id first (`const attId = \`att_${randomId().slice(0,16)}\``) before computing the key, then set `const storageKey = \`attachments/${id}/${attId}/${safeName}\``. Reuse `attId` in the `db.insert(...).values({ id: attId, ... })` at line 319-320.
- [ ] In `messages.ts` (loop at line 959), apply the identical change: hoist `attId` before line 970, use `\`attachments/${id}/${attId}/${att.filename}\``, and pass `id: attId` into the insert at line 972-973.

#### Phase 2 — Regression guard
- [ ] Add a unique index on `attachments.storage_key` in `schema/messages.ts:90-105` plus a hand-written migration (next number after `0017`) `CREATE UNIQUE INDEX ... ON attachments (storage_key)` so any future key-collapse fails loudly instead of overwriting.

### Tests
- In `tests/src/audit-fixes.test.ts`: ingest a fixture message with two attachments both named `image001.png` (and one with two unnamed parts). Assert the two persisted rows have distinct `storage_key` values and that fetching each key returns that attachment's original bytes. Write it failing against current code first (both rows share one key), then apply the fix.

### Validation
- `pnpm --filter @myronai/tests test` (or the repo's test runner) — new attachment test passes.
- `pnpm --filter @myronai/db migrate` applies the unique-index migration cleanly on a fresh DB.
- Manual: send/ingest a multipart message with duplicate-named attachments, download each via `GET` (`messages.ts:500`) and diff bytes.

### Risks & rollback
Key path changes only affect newly written attachments; existing rows keep their old keys and remain readable (reads are by stored `storage_key`, so no backfill needed). The Phase 2 unique index can fail to create if pre-fix duplicate keys already exist in production — run a dedup/report query first, or ship Phase 1 alone and gate the index on a clean check. Rollback is reverting the two one-line key changes and dropping the index; no data migration to undo.

---

## 8. Thread mutation and spam-training endpoints require only messages:read

**Severity:** high · **Category:** authorization · **Effort:** M · **Files:** `apps/api/src/routes/messages.ts`, `packages/contracts/src/scopes.ts`

### Problem
`PATCH /v1/threads/:id` (`messages.ts:236`) and `POST /v1/threads/batch-update` (`messages.ts:291`) are both gated with `requireScope("messages:read")`, yet each mutates thread state via `threadFlagUpdates()` — `starred`/`archived`/`trashed`/`unread` plus `labels` — and calls `recordSpamFeedback()` (`messages.ts:257`, `309`). `recordSpamFeedback` (`messages.ts:82-113`) inserts a `spam_feedback` row and calls `publishCentroidInvalidation(thread.org_id)` whenever the `spam` label membership flips. The dedicated `labels:write` scope exists (`scopes.ts:39`) and is correctly enforced on label-definition CRUD (`labels.ts:30,56,77`), but thread relabeling bypasses it entirely.

### Why it matters
The `reader` preset (`scopes.ts:78`) grants `messages:read`+`labels:read` but deliberately omits `labels:write`. A purely read-only monitoring key can therefore trash/archive/hide up to 200 threads per batch on any inbox it can reach, and — independent of inbox scope — poison the org-wide spam classifier by toggling `spam`/`ham`, since `publishCentroidInvalidation` operates on `org_id`. Destructive mail mutation is bounded by `checkInboxAccess`/`effectiveInboxIds`, but classifier corruption is org-wide. Least-privilege violation with a data-integrity blast radius from a nominally read-only credential.

### Root cause
`requireScope` (`auth.ts:308`) checks exactly one scope at middleware time; these routes chose the lowest-privilege gate (`messages:read`) for handlers that perform state mutations. There is no `messages:write` scope in `SCOPES` (`scopes.ts:24-30`) to gate flag changes, and no per-field enforcement to demand `labels:write` for label operations.

### Remediation plan
#### Phase 1 — Add the missing write scope
- [ ] Add `"messages:write"` to `SCOPES` (`scopes.ts:24-30`).
- [ ] Add `messages:write` to the `sender` and `agent` presets (`scopes.ts:79-106`); leave `reader` without it. `admin` already spreads `...SCOPES`.

#### Phase 2 — Enforce per-field scopes in the handlers
- [ ] In both PATCH (`messages.ts:238`) and batch-update (`messages.ts:293`) handlers, after `c.get("principal")`, add a guard: if any of `starred/archived/trashed/unread` is present, require `hasScope(p.scopes, "messages:write")`; if any of `add_label(s)/remove_label(s)/set_labels` is present, require `hasScope(p.scopes, "labels:write")`. Skip the check for `p.type === "user"` (mirrors `requireScope` at `auth.ts:312`). Throw `Errors.forbidden(...)` otherwise.
- [ ] Keep `requireScope("messages:read")` as the base middleware (reading the thread still needs it).

### Tests
- In `tests/src/audit-fixes.test.ts`: assert a `reader`-scoped principal (`messages:read`, no `labels:write`/`messages:write`) is rejected (403) when PATCH body sets `trashed:true` or `add_label:"spam"`, and confirm no `spam_feedback` row / `publishCentroidInvalidation` call occurs. Add a passing case: an `agent`-scoped key applies labels successfully. Write the failing cases first.

### Validation
- `pnpm --filter @myronai/tests test`; `pnpm --filter @myronai/api typecheck`.
- Manual: mint a `reader` key, `curl -X PATCH /v1/threads/:id -d '{"add_label":"spam"}'` → expect 403; repeat with an `agent` key → 200.

### Risks & rollback
Additive scope; no DB migration. Existing `reader` keys that relied on the loophole to relabel will now 403 — intended, but call it out in release notes. Roll back by reverting the two commits (scope + handler guards); no data changes to undo.

---

## 9. Flagship verification-code extraction is broken in both SDKs

**Severity:** high · **Category:** correctness · **Effort:** M · **Files:** `packages/sdk-ts/src/index.ts`, `packages/sdk-py/src/myronai/__init__.py`

### Problem
`waitForCode` (sdk-ts `index.ts:294-327`) builds `haystack = ${latest.subject} ${latest.text_body ?? ""} ${latest.html_body ?? ""}` (line 313) and runs `haystack.match(/\b(\d{4,8})\b/)` (line 297,314) — a non-global match that returns the FIRST 4-8 digit run in document order, so a footer year, date, ZIP, or order number wins over the real code. The digits-only default can never match the alphanumeric codes the docstring promises (line 271-272). The poll loop marks whole THREAD ids seen (`if (seen.has(thread.id)) continue; seen.add(thread.id)`, lines 305-306) and inspects only `full.messages[full.messages.length - 1]` (line 308), so a code appended to an already-polled thread is skipped forever. In sdk-py, `match.group(1) or match.group(0)` (`__init__.py:135`) raises `IndexError` on any groupless custom `pattern` (e.g. `\d{6}`) because `group(1)` throws before `or` evaluates.

### Why it matters
Verification-code intake is THE reason an agent is given an inbox. Agents submit wrong codes (footer year instead of OTP), hang the full 120s then throw 408 on confirm-then-code flows (ingest threads by In-Reply-To/References/normalized subject — `ingest.ts:249-254`), and hard-crash on documented Python usage. Every SDK consumer of the default signup/verification flow is affected.

### Root cause
Extraction uses an unanchored, non-global, digits-only regex over concatenated HTML with no keyword proximity; dedup keys on thread id not message id and reads only the last message; Python uses group-index access that assumes a capture group exists.

### Remediation plan
#### Phase 1 — Correct extraction (both SDKs)
- [ ] In `waitForCode`/`wait_for_code`, strip HTML from `html_body` and scan `text_body` first, HTML only as fallback.
- [ ] Collect ALL matches (global flag / `finditer`); prefer the candidate nearest a keyword (`code|verification|otp|passcode`); fall back to first match.
- [ ] Default pattern to alphanumeric `\b([A-Z0-9]{4,8})\b` with a digit-presence guard; update docstrings to match reality.

#### Phase 2 — Thread re-examination
- [ ] Change `seen` to track MESSAGE ids; iterate every inbound message in `full.messages`, not just the last; re-fetch threads each poll instead of caching whole threads as seen.

#### Phase 3 — Python safety
- [ ] Replace `match.group(1) or match.group(0)` with `match.group(1) if match.re.groups else match.group(0)`.

### Tests
- `tests/src/audit-fixes.test.ts` (new cases): assert `waitForCode` returns the keyword-adjacent code when a `© 2026` year precedes it; returns an alphanumeric `ABC123`; detects a code appended as a 2nd message to a previously-seen thread.
- sdk-py test: `wait_for_code(..., pattern=r"\d{6}")` returns the code without raising `IndexError`.

### Validation
- `pnpm --filter @myronai/sdk-ts test` and `cd packages/sdk-py && pytest`.
- Manual: seed an inbox with a confirm-then-code thread; confirm the SDK returns the correct code under the default pattern within one poll.

### Risks & rollback
Client-only change, no migration. Alphanumeric default could over-match noise — the digit-presence guard + keyword proximity mitigates; if regressions appear, revert the default pattern to `\b(\d{4,8})\b` while keeping the Phase 2/3 fixes, which are strictly safer.

---

I have everything confirmed. Writing the section.

## 10. Shipped Docker/Helm deployment can't reach /api/auth — login, session, and OAuth are broken out of the box

**Severity:** high · **Category:** session-oauth · **Effort:** S · **Files:** `docker/web-nginx.conf`, `charts/myronai/templates/web-deployment.yaml`, `charts/myronai/values.yaml`

### Problem
better-auth mounts its entire handler under `/api/auth/*` and `/api/session` (`apps/api/src/routes/auth.ts:14,18`), and the SPA calls those endpoints with relative URLs (`authClient baseURL = import.meta.env.VITE_API_URL ?? ""` at `apps/web/src/lib/auth-client.ts:14`). The production nginx in `docker/web-nginx.conf` defines only `location /`, `location /v1/`, and `location /internal/` — there is **no** `location /api/`. So every `/api/auth/*` and `/api/session` request falls through to `location /` → `try_files $uri $uri/ /index.html`, returning the SPA HTML with HTTP 200 instead of hitting better-auth. The Helm default nginx (`web-deployment.yaml`, `defaultNginxConfig` template) and the ingress `paths` block (`values.yaml:267-284`, only `web`/`api`/`internal`/`mcp`, no `/api`) have the identical omission.

### Why it matters
Every web user of the two primary supported self-host paths (`docker compose up` and `helm install`) is affected: password sign-in/sign-up, `useSession()` resolution, sign-out, TOTP, and Google/GitHub OAuth callbacks all silently fail because they receive `index.html` (200) rather than an auth response. The app cannot establish a session at all — table-stakes broken with 100% reach. The gap is invisible in dev because `apps/web/vite.config.ts:27` proxies `/api` (with `ws: true`); it only surfaces in prod.

### Root cause
The dev vite proxy forwards three prefixes (`/v1`, `/internal`, `/api`) but the prod nginx configs and the Helm ingress were written mirroring only two of them, dropping `/api`. Auth path wiring diverges between dev and prod.

### Remediation plan
#### Phase 1 — Fix the compose nginx
- [ ] In `docker/web-nginx.conf`, add a `location /api/ { proxy_pass http://api:8787; }` block after `/internal/`, copying the full proxy header set + `proxy_http_version 1.1` and `Upgrade`/`Connection` upgrade headers from the `/v1/` block (OAuth/session need them and match dev's `ws: true`).

#### Phase 2 — Fix the Helm chart
- [ ] In `charts/myronai/templates/web-deployment.yaml`, add the same `location /api/ { proxy_pass http://${API_UPSTREAM}; ... }` block to the `myronai.web.defaultNginxConfig` template (with upgrade headers). The `checksum/nginx-config` annotation already rolls pods on change.
- [ ] In `charts/myronai/values.yaml` under `ingress.paths`, add an `api-auth` entry (`enabled: true`, `path: /api`, `pathType: Prefix`) routed to the `api` service, and add the matching rule to `charts/myronai/templates/ingress.yaml` (list before the `web` catch-all so the more-specific prefix wins), so split-host ingress deployments also route `/api`.

### Tests
- Add `docker/web-nginx.conf` coverage: a lightweight assertion (script or CI step under `tests/`) that greps the shipped nginx conf and the rendered `helm template` output for a `location /api/` (and an ingress `path: /api`) block, failing when absent — write the assertion first against current files to confirm it fails.

### Validation
- `docker compose -f docker/docker-compose.yml up -d web api`, then `curl -i http://localhost:5173/api/session` returns a JSON/401 auth response, **not** `text/html` index. Repeat for `POST /api/auth/sign-in/email`.
- `helm template charts/myronai --set ingress.enabled=true | grep -A2 'path: /api'` shows the api backend; render the ConfigMap and confirm `location /api/`.
- Manual: load the SPA, sign in with password, confirm `useSession()` populates and an OAuth round-trip completes.

### Risks & rollback
Config-only change, no schema/migration. Risk is minimal: `/api/` is more specific than `/`, so it cannot shadow existing SPA or `/v1` routes. If a proxy misconfig breaks the page, revert the two config files and re-deploy — no state to unwind.

---

## How to work through this

1. Start each item from the failing test in its **Tests** block (TDD) — it reproduces the issue before you touch the fix.
2. Bring up the stack once: `docker compose -f docker/docker-compose.test.yml up -d`.
3. Gate every branch on `pnpm typecheck && pnpm build && pnpm test:unit` plus the relevant `tests/` integration suite (each section's **Validation** has the exact commands).
4. Wave 1 items are independent and parallelizable; #10 unblocks anyone deploying, so consider it first.

_Generated by a multi-agent second-pass deep-dive. Findings cite `file:line` against the post-fix working tree at base commit `9d16583`; line numbers may drift as you edit._
