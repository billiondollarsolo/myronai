# AgentMail Parity Audit — Fixes & Additions

**Audit date:** 2026-07-06
**Method:** Full crawl of AgentMail's published surface (`docs.agentmail.to` OpenAPI 3.1 — 79 paths / 230 schemas, AsyncAPI 2.6, docs pages, pricing) compared against a complete code inventory of this repo (every route, worker, schema, SDK method, MCP tool, UI route), plus a full local test run against the live dev stack.

This file supersedes `ADMIN_GAPS.md` — **all four workstreams (A–D) in that file have shipped and were verified in this audit** (PATCH endpoints, webhook redeliver, suppressions + provider feedback receivers, SRS, DMARC ingestion, DKIM rotation, retention sweep, org settings, all admin UI pages). Delete or archive `ADMIN_GAPS.md`.

---

## Verification baseline (all green as of this audit)

| Check | Result |
|---|---|
| `pnpm typecheck` | 20/20 tasks clean |
| `pnpm build` | 13/13 tasks |
| `pnpm test:unit` | 29/29 (crypto, DNS/SPF-per-provider, SRS, DMARC parse, embeddings) |
| `pnpm test:integration` | 8/8 (health, whoami, inbox CRUD, send, SMTP receive→thread→store, FTS, approval flow, idempotency) |
| `tests/src/srs-integration.test.ts` + `dmarc-ingest.test.ts` | 8/8 |
| `tests/src/routing.ts` | 5/5 (aliases, catch-all, send-as, auto-provision) |
| `tests/src/workspace.ts` | 6/6 (groups, key rotation, audit, retention) |

**Fixed during audit:** root `package.json` `test:unit` / `test:integration` scripts pointed at a nonexistent `test:dev` script in `@myronai/tests`. Now call `test:unit` / `test:integration` directly.

**How to reproduce validation:**
```bash
docker compose -f docker/docker-compose.test.yml up -d   # pg 9550, valkey 9551, mailpit 9552/9553, rustfs 9557
pnpm dev                                                  # api 9554, smtp 9555 on host
pnpm typecheck && pnpm build && pnpm test:unit
DATABASE_URL=postgres://myronai:myronai@localhost:9550/myronai REDIS_URL=redis://localhost:9551 pnpm test:integration
cd tests && DATABASE_URL=... REDIS_URL=... npx tsx --test src/routing.ts src/workspace.ts src/srs-integration.test.ts src/dmarc-ingest.test.ts
```

---

## Where MyronAI already exceeds AgentMail (no action)

Approval-policy engine + human queue · 9 outbound providers (vs 1 managed infra) · per-agent RBAC + user-agent roles · mail groups / distribution lists · aliases + catch-all + send-as · audit log + event log with retention · DMARC aggregate-report ingestion + viewer · SRS for forwards · suppression list **with admin UI** · semantic/hybrid search (pgvector) · draft approve/edit/reject webhook events · thread.created/updated events · self-hosting, full web UI, billing plans, TOTP MFA + social login.

AgentMail-only items that are **explicit non-goals** for a self-hosted product: EU-region hosted endpoints, x402/MPP machine payments, SOC 2 certification, Svix as the webhook transport (our own HMAC + delivery log + redeliver is functional parity), hosted pricing tiers.

---

## P0 — Defects (fix now)

### P0.1 Dead `reply_all` policy condition / missing reply-all endpoint
- **Problem:** `apps/api/src/lib/policy.ts:132` evaluates `ctx.action_type === "reply_all"`, and `packages/contracts/src/schemas.ts:240` declares the `reply_all` action type — but **no route ever produces it**. There is no `POST /v1/messages/:id/reply-all`; `POST /v1/messages/:id/reply` defaults to the original sender only and never carries CC. Any admin who writes a `reply_all` policy rule gets a rule that can never match. AgentMail ships `/reply-all` as a first-class endpoint.
- **Fix:** Add `POST /v1/messages/:id/reply-all` in `apps/api/src/routes/messages.ts` (clone of reply; recipients = original `from` + `to` + `cc` minus own inbox address; pass `action_type: "reply_all"` into `sendOrQueue`). Mirror in: `packages/sdk-ts` (`messages.replyAll`), `packages/sdk-py`, MCP server (`reply_all_message` or a `reply_all: true` flag on `reply_message`), CLI (`message reply --all`).
- **Tests:** integration — reply-all to a message with CCs hits all recipients minus self; policy test — a `reply_all` condition rule gates reply-all but not plain reply.
- **Validation:** `pnpm test:integration`; manual: reply-all in web UI thread view (add button) produces correct recipient set.

### P0.2 Delete stale `ADMIN_GAPS.md`
- Everything in it shipped. Its presence misleads (it describes A2–A5 as "stubs", suppressions as "never written", etc.). Archive or delete; this file replaces it.

---

## P1 — Core API parity gaps

### P1.1 Scheduled send (`send_at` on drafts)
- **AgentMail:** draft create accepts `send_at` (ISO); draft has `send_status: scheduled | sending | failed`. Scheduling is draft-only (no scheduling on direct send) — match that shape.
- **Add:**
  - `packages/db/src/schema/approvals.ts` (drafts table): `send_at timestamptz`, `send_status text` (`scheduled|sending|sent|failed`), migration.
  - `packages/contracts/src/schemas.ts`: `send_at` on `CreateDraftSchema`/`PatchDraftSchema`.
  - `apps/api/src/routes/approvals.ts`: accept + validate (must be future); `PATCH` can reschedule/cancel while `scheduled`.
  - `apps/worker/src/workers/housekeeping.ts` (runs every 60s already): sweep drafts where `send_at <= now() AND send_status='scheduled' AND state='draft'` → enqueue outbound, set `sending` → `sent`/`failed`. Interaction with approvals: a scheduled draft that trips a `require_approval` policy goes to `pending_approval` at send-time, not silently out.
  - SDKs/CLI/MCP: pass-through param; web UI: date-time picker on compose/draft.
- **Tests:** unit — sweep picks due drafts only; integration — create draft with `send_at` 2s ahead → poll message reaches `sent`; a scheduled draft subject to approval policy lands in the approvals queue instead.
- **Validation:** mailpit shows the message arriving after the scheduled time.

### P1.2 Message-level label mutation + batch operations
- **AgentMail:** `PATCH /messages/{id}` with `add_labels`/`remove_labels` (arrays), plus `POST .../messages/batch-get` and `batch-update`. MyronAI only mutates labels at thread level (`PATCH /v1/threads/:id`, singular `add_label`/`remove_label`).
- **Add:**
  - Messages table: `labels text[]` (currently labels live on threads only) OR document/keep thread-level as the canonical model and add `add_labels`/`remove_labels` (plural, arrays) to the thread PATCH for shape parity. **Recommended: keep thread-level canon, add plural array params + batch endpoint** — message-level labels duplicate state for little agent value.
  - `POST /v1/threads/batch-get` (ids[] → threads) and `POST /v1/threads/batch-update` (ids[], add_labels, remove_labels, starred/archived/trashed) in `apps/api/src/routes/messages.ts`.
  - SDKs: `threads.batchGet/batchUpdate`.
- **Tests:** integration — batch-update 3 threads adds a label to all; batch-get returns exactly the requested set with access control enforced (foreign-org id → filtered out, not 500).
- **Validation:** web UI multi-select in inbox list uses the batch endpoint.

### P1.3 Inbound spam / blocked / unauthenticated pipeline
- **AgentMail:** every inbound message gets verdicts — spam-scanned, list-blocked, SPF/DKIM-failed ("unauthenticated") — stored but segregated: excluded from lists by default (`include_spam` / `include_blocked` / `include_unauthenticated` / `include_trash` query flags), dedicated event types `message.received.spam|blocked|unauthenticated`, per-verdict read permissions. Viruses rejected outright.
- **MyronAI today:** inbox `allow_list`/`block_list` exist and route, but there's no spam scan, no inbound SPF/DKIM verification, no verdict labels, no include_* flags, no verdict events. (Was "out of scope" in ADMIN_GAPS; it is a real parity gap.)
- **Add (phased):**
  1. **Inbound authentication (no new deps):** in `apps/worker/src/workers/ingest.ts`, verify SPF (check connecting IP recorded by smtp-inbound against sender domain's SPF via `packages/core/src/dns.ts` resolver) and DKIM (mailparser exposes signature; verify with `mailauth` or `dkim-signature` verification — `mailauth` npm does SPF+DKIM+DMARC+ARC in one). Store `auth_results jsonb` on messages; tag thread label `unauthenticated` on fail.
  2. **Blocked verdict:** when `block_list` matches, currently the message is dropped/filtered — instead store it with `blocked` verdict label and emit `message.received.blocked`.
  3. **Spam scanning:** optional Rspamd sidecar (`RSPAMD_URL` env; skip when unset — same graceful-degrade pattern as embeddings). Score → `spam` verdict label + `message.received.spam` event. Add rspamd service to docker-compose (optional profile).
  4. **List flags:** `include_spam|blocked|unauthenticated|trash` (default false) on thread/message list + search endpoints.
  5. **Events:** extend `packages/contracts/src/events.ts` `MESSAGE_EVENTS` with the three sub-types; they flow through existing webhook/WS plumbing automatically.
- **Tests:** unit — SPF/DKIM verdict mapping; integration — send via SMTP from a domain with no SPF alignment → message stored with `unauthenticated`, excluded from default list, included with flag, `message.received.unauthenticated` webhook fired; blocked sender → `blocked` verdict.
- **Validation:** mailpit/manual SMTP send + `GET /v1/inboxes/:id/messages?include_unauthenticated=true`.

### P1.4 Directional allow/block lists (send / receive / reply) at org scope
- **AgentMail:** `/v0/lists/{send|receive|reply}/{allow|block}` with email-or-domain entries + optional reason, at org, pod, and inbox scope. Controls who an inbox may **send to**, **receive from**, and **reply to**.
- **MyronAI today:** per-inbox `allow_list`/`block_list` (receive-direction only) + suppressions (send-direction, bounce-driven only). No outbound recipient policy list, no org-level list resource.
- **Add:**
  - New table `list_entries` (`org_id, inbox_id nullable, direction enum(send|receive|reply), type enum(allow|block), entry text, entry_type enum(email|domain), reason, created_at`; unique on scope+direction+type+entry).
  - Routes `GET/POST/DELETE /v1/lists/:direction/:type` (org) and `/v1/inboxes/:id/lists/:direction/:type` in a new `apps/api/src/routes/lists.ts`.
  - Enforcement: **send/reply** — in `sendOrQueue` (`apps/api/src/routes/messages.ts`) before policy evaluation: block → 403 `recipient_blocked`; allow-list non-empty → recipients must match. **receive** — merge with existing inbox allow/block in ingest routing (`packages/core/src/routing.ts`), keeping the legacy per-inbox arrays as a compatibility layer (or migrate them into `list_entries`).
  - Admin UI page + SDK/CLI methods.
- **Tests:** unit — matcher (email vs domain vs subdomain); integration — org-level send-block prevents API send with 403; receive-block routes to `blocked` verdict (ties into P1.3.2).
- **Validation:** create block entry via UI, attempt send, observe 403 + audit log entry.

### P1.5 Richer list/search filters
- **AgentMail:** thread/message lists accept repeatable substring filters `senders`, `recipients`, `subject`, plus `before`/`after` timestamps and `ascending`. Search returns match **highlights**.
- **Add:** query params on `GET /v1/inboxes/:id/messages` and `/v1/messages/search`: `sender`, `recipient`, `subject` (ILIKE substring, repeatable), `before`, `after`, `ascending`. Highlights: use `ts_headline` in the existing FTS query and return `highlights` per hit.
- **Tests:** integration — filter by sender substring returns only matching threads; search response contains `<mark>`-style highlight for the matched token.
- **Validation:** web UI search results show highlighted snippets.

### P1.6 `domain.verified` event
- **AgentMail** emits `domain.verified` via webhooks + WS. MyronAI's `POST /v1/admin/domains/:id/verify-dns` updates flags silently.
- **Add:** `DOMAIN_EVENTS = ["domain.verified"]` in `packages/contracts/src/events.ts` (+ `ALL_EVENTS`); emit from the verify-dns route when all three checks flip to verified (only on transition, not on re-verify). Flows through existing webhook/WS workers unchanged.
- **Tests:** integration — mock DNS verify success → webhook delivery row with event `domain.verified`.

---

## P2 — Platform parity gaps

### P2.1 Pods (multi-tenant scoping) — activate the existing hook
- **AgentMail:** org → pod → inbox hierarchy; pods get their own inboxes/domains/webhooks/keys/metrics; pod-scoped API keys give hard tenant isolation for platform builders.
- **MyronAI today:** `pods` table exists (schema hook), single-org mode everywhere, `resolveOrgByDomain` TODO in `apps/api/src/routes/feedback.ts:38-46` returns the first org.
- **Decision needed first:** is multi-tenancy a goal for this deployment? If not, explicitly mark pods as dormant in README and close. If yes:
  - Pod CRUD routes; `pod_id` column on inboxes/domains/webhooks/api_keys; key scoping (`pod_id` on api_keys constrains all queries); fix `resolveOrgByDomain` to map recipient domain → owning org/pod.
- **Tests:** pod-scoped key cannot read another pod's inboxes (403), feedback event routes to correct org by domain.
- **Effort:** large (touches most queries). Recommend: defer unless multi-tenant is on the roadmap; **but fix `resolveOrgByDomain`'s domain→org lookup now** (small, correct even single-org: `select orgs join domains where domains.name = :domain`).

### P2.2 Metrics API (time-bucketed events + usage series)
- **AgentMail:** `GET /metrics/events` (bucketed counts by event type, `period` 1s–1d) and `GET /metrics/usage` (`storage_bytes`, `message_count`, `thread_count`, `inbox_count`, `domain_count`) at each scope.
- **MyronAI today:** `GET /v1/admin/stats` (point-in-time counters), `GET /v1/admin/usage` (billing-period usage), `GET /v1/admin/events` (raw event_log query). Close, but no time-bucketed series and nothing at inbox scope for agents.
- **Add:** `GET /v1/metrics/events?event_types=&start=&end=&period=` — `date_bin` aggregation over `event_log`; `GET /v1/metrics/usage?types=` — counts from messages/threads/inboxes + storage sum from attachments/raw sizes. Expose to API keys with a new `metrics:read` scope (agents can self-monitor). SDK methods + a small chart on the admin overview.
- **Tests:** integration — send 2 messages, query metrics with 60s bucket, counts match.

### P2.3 Webhook `inbox_ids` filtering
- **AgentMail:** webhooks accept `inbox_ids` / `pod_ids` filters (≤10 each). MyronAI webhooks fire org-wide per event type; `apps/worker/src/workers/webhooks.ts` already receives `inbox_id` per event but doesn't filter on it.
- **Add:** `inbox_ids text[]` on `webhooks` table + create/PATCH schemas; in the webhook worker's fan-out, skip webhooks whose `inbox_ids` is non-empty and doesn't contain the event's `inbox_id`. UI: inbox multi-select on the webhook form.
- **Tests:** integration — webhook filtered to inbox A receives no event for inbox B.

### P2.4 WS subscription: event-type filtering
- **AgentMail:** WS subscribe takes `inbox_ids`, `pod_ids`, **and `event_types`**; spam/blocked/unauthenticated excluded by default. MyronAI's `apps/api/src/lib/ws.ts` supports per-inbox subscribe only.
- **Add:** accept `event_types` in the subscribe message; filter server-side before `ws.send`. Default-exclude the P1.3 verdict events once they exist.
- **Tests:** WS integration — subscriber with `event_types:["message.received"]` doesn't receive `thread.updated`.

### P2.5 Attachment sending: URL fetch + inline CID
- **AgentMail:** send attachments as base64 **or `url`** (server fetches), with `content_id` for inline images and `content_disposition`. MyronAI send schema (`packages/contracts/src/schemas.ts:147`) takes base64 `data` only; the attachments table already has `cid`.
- **Add:** extend send/reply/forward attachment schema with `url` (mutually exclusive with `data`; fetch in API or outbound worker with size cap + content-type sniff + SSRF guard: block private IP ranges), `content_id`, `content_disposition`. Outbound worker: set CID headers for inline parts.
- **Tests:** unit — SSRF guard rejects `http://169.254.169.254/`, `http://localhost:9550`; integration — send with `url` attachment → mailpit shows attachment; inline CID renders in HTML part.

### P2.6 Domain extras: zone file, subdomain inboxes, verification state machine
- **Zone file:** `GET /v1/admin/domains/:id/zone-file` — render existing `dns_records` as BIND zone-file text. Trivial; nice DX.
- **`subdomains_enabled`:** flag on domains; when set, inbox create accepts `local@sub.domain.com` for any subdomain of a verified domain; expected records gain wildcard MX `*.<domain>`; verify-dns checks it. Ingest routing must match inbox by full address (already does).
- **Verification status enum:** replace/augment boolean `spf_ok/dkim_ok/dmarc_ok` presentation with a status machine (`not_started → pending → verifying → verified / failed`) — presentation-level; keep booleans in DB, derive status in the route.
- **Tests:** zone-file golden test; subdomain inbox receives SMTP mail in routing suite.

### P2.7 Cursor pagination (parity-style, optional)
- MyronAI uses `limit`/`offset` everywhere; AgentMail uses `limit` + `page_token`. Offset pagination is functionally fine at self-hosted scale but degrades on deep pages and can skip/duplicate under concurrent writes.
- **If desired:** add keyset cursor (`page_token` = base64 of `(last_message_at, id)`) on the two hot lists (threads, messages), keep `offset` for the admin UI. Low urgency.

---

## P3 — Ecosystem / surface parity

### P3.1 OpenAPI + AsyncAPI + llms.txt publication
- AgentMail publishes OpenAPI 3.1, AsyncAPI 2.6, `llms.txt` / `llms-full.txt` — this is *the* agent-native DX feature (agents self-serve the spec).
- **Add:** adopt `@hono/zod-openapi` (schemas already in Zod — mostly mechanical): serve `GET /openapi.json` + `/llms.txt` (generated route+description dump). AsyncAPI for the WS stream is a hand-written small doc. Wire a CI check that the spec builds.
- **Tests:** typecheck + a test asserting every registered route appears in the spec (catch drift).

### P3.2 CLI coverage
- MyronAI CLI: whoami, inbox, message, draft, onboard. AgentMail CLI also covers **webhooks, domains, api-keys, threads** + output formats (json/yaml/pretty).
- **Add:** `webhook list|create|delete`, `domain list|verify|records`, `key list|create|rotate|revoke`, `thread get|list`, `--json` flag. All SDK methods exist; this is plumbing in `cli/src/index.ts`.
- **Tests:** smoke test invoking each command against the dev stack (add to `tests/src/`).

### P3.3 MCP server deltas
- Have 14 tools incl. `wait_for_verification_code` + approval tools (both **beyond** AgentMail). AgentMail's 17 include `update_message` (labels), `update_draft`, `delete_draft`, `get_attachment` (content fetch).
- **Add:** `update_thread_labels`, `update_draft`, `delete_draft`, `get_attachment` (returns base64 or text extract). Optional: HTTP transport variant for hosted use (currently stdio-only).
- **Tests:** extend MCP smoke test (tool list snapshot + one call per new tool).

### P3.4 SDK websocket helpers
- Python SDK exposes `stream_url()`; TS SDK has no WS helper. AgentMail's TS SDK auto-reconnects.
- **Add:** `client.stream({inbox_ids, event_types, onEvent})` with exponential-backoff reconnect in `packages/sdk-ts`; same for Python (`async for event in client.stream(...)`).
- **Tests:** integration — receive `message.received` over SDK stream during the SMTP test.

### P3.5 IMAP/SMTP protocol access — decide, likely defer
- AgentMail runs IMAP (`:993`, IDLE) and authenticated SMTP submission (`:465/:587`, login = inbox email + API key). This lets any mail client / legacy tool use agent inboxes.
- Self-hosted equivalent is a significant new daemon (e.g. `wildduck` or a custom `imap-server` on top of the messages table) + SMTP submission with API-key auth on the existing smtp-inbound.
- **Recommendation:** defer IMAP; **SMTP submission is cheap** — add an authenticated submission listener (port 587, AUTH PLAIN with inbox email + API key, then feed into the existing `sendOrQueue` path so approval policies still apply). Decide explicitly and record it.

### P3.6 Inbound SMTP hardening (carried over from ADMIN_GAPS "out of scope")
- `apps/smtp-inbound/src/index.ts`: no STARTTLS, no connection/IP limits. Add `SMTP_TLS_CERT/KEY` env → enable STARTTLS; simple per-IP connection cap. Required before exposing port 25 publicly; fine to skip behind Cloudflare Email Routing.
- **Tests:** openssl s_client STARTTLS handshake in integration env.

---

## Deliberate non-parity (document, don't build)

| AgentMail feature | Why skipped |
|---|---|
| EU region endpoints, dedicated IPs, white-label | Hosted-service concerns; self-hosters pick their own region/IPs |
| x402 / MPP machine payments | Payment rails for their hosted billing |
| SOC 2 / compliance program | Organizational, not code |
| Svix webhook transport | Own HMAC + delivery log + redeliver = functional parity |
| Plan tiers / daily send caps | Plans/quotas exist (`plans`, `usage_events`, `assertQuota`); tiering is deployment policy |
| AI auto-labeling | Not shipped by AgentMail either ("in development") |

Also note (verified): AgentMail has **no** inbox pause/snooze, no OTP-extraction API (ours `wait_for_verification_code` is a differentiator), no webhook test/replay (we have redeliver — we're ahead), no templates/campaigns.

---

## Suggested sequencing

1. **P0.1 + P0.2** — reply-all + delete stale doc (½ day)
2. **P1.6, P2.3, P2.4** — domain.verified event, webhook inbox filter, WS event filter (1 day, all in existing plumbing)
3. **P1.1** — scheduled send (1–2 days)
4. **P1.2 + P1.5** — batch ops + list filters/highlights (2 days)
5. **P1.4** — directional lists (2–3 days)
6. **P1.3** — inbound auth verdicts, then optional Rspamd (3–5 days)
7. **P3.1 + P3.2 + P3.3 + P3.4** — spec publication, CLI, MCP, SDK stream (3–4 days)
8. **P2.5, P2.6, P2.7** — attachment URL/CID, domain extras, cursors (2–3 days)
9. **P2.1 / P3.5 / P3.6** — pods, IMAP/SMTP access, SMTP hardening — **decision items**, schedule only if the deployment needs them; do the small `resolveOrgByDomain` fix regardless.

## Test/validation additions that must land with the work

- Every new endpoint: integration test in `tests/src/` against the compose stack (pattern exists in `helpers.ts`).
- Extend `tests/src/index.ts` main suite with: reply-all recipient set, scheduled-send, batch update, include_* filters, webhook inbox filtering.
- Add a **spec-drift test** once P3.1 lands (all routes present in openapi.json).
- Keep the unit suite dependency-free (current 29 run in <1s — preserve that).
- CI: `pnpm typecheck && pnpm build && pnpm test:unit` minimum; nightly integration against compose.
