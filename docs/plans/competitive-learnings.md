# Competitive Learnings — `chekusu/mails`

**Source:** [github.com/chekusu/mails](https://github.com/chekusu/mails) (`mails`, v1.5.6) — "Email infrastructure for AI agents." Studied 2026-07-07 from a local clone.

**What it is:** the *opposite architectural bet* from MyronAI — Cloudflare-native (Email Routing `email()` handler for inbound, Workers + D1/SQLite for storage, a 2-provider send chain), bun, zero runtime deps, single-binary CLI. Trivially deployable, but Cloudflare-locked and far less capable: no human-in-the-loop, no pods/multi-tenancy, no webhooks (poll-only), 2 providers, no Python SDK.

This doc captures what's worth borrowing. The **provider fallback chain (#1)** has a full plan below and is being built; the rest is a prioritized backlog.

---

## Borrow-worthy, prioritized

| # | Idea | Why it matters for MyronAI | Effort |
|---|------|----------------------------|--------|
| 1 | **Outbound provider fallback chain** | We have 9 adapters but send via exactly one (`DEFAULT_OUTBOUND_PROVIDER`) — a single provider outage kills outbound. `mails` chains providers with per-request `supports()` + automatic failover + an `attempts` log (`worker/src/providers/chain.ts`). Real reliability gap, clean fit. | Medium |
| 2 | **Unified agent-onboarding doc** | Their `skill.md` is one deterministic path (install → credentials → send → receive → wait-for-code) covering CLI+SDK+HTTP in a single file. Ours is spread across `docs/{cli,sdk,mcp}.md` + `llms.txt`. Consolidating serves the agent-native positioning. | Low |
| 3 | **CLI static binary + ergonomics** | `bun build --compile` ships a zero-runtime binary (great for sandboxed/CI agents); plus a `waitForCode(inboxId)` shorthand alongside our richer `{fromDomain,pattern}` form, and flat CLI aliases (`myronai send`). | Low |
| 4 | **Attachment text extraction for search** | Index text from safe types (JSON/CSV/MD/TXT) into a searchable field with a status enum (`pending/done/unsupported`). Makes attachments searchable without blob indexing; plugs into our FTS/pgvector. | Low–Med |
| 5 | **Cloudflare Email Routing inbound adapter (optional)** | Their whole receive path is a Worker `email()` handler — no MTA, no port 25. Given the k8s port-25 LoadBalancer pain, an optional "receive via Cloudflare → webhook → our ingest" path lets users skip running SMTP entirely. | Med–High |

### Corrections to the study's read of our code
- Our `/onboard` **already** returns an inbox + API key with zero credentials (not "needs a key first" as the study claimed). If anything it's *too* open (no human gate) — a security note, not a DX gap to copy from their `claim` flow.
- We use `mailparser`, not Postal.js.

### Explicitly skip
Cloudflare lock-in, the 2-provider ceiling, poll-only (no webhooks), and the open/anonymous claim flow. Our self-hosted SMTP, pods, human-in-the-loop approvals, webhooks + WS, and Python SDK are the moat — don't regress toward their simplicity.

---

## Plan: Outbound provider fallback chain (#1) — SHIPPED

**Status:** shipped. `apps/worker/src/providers/chain.ts` (`resolveProviderChain` + pure `_sendWithChain`), `supports?()` + `AllProvidersFailedError`/`UnsupportedFeatureError` in `types.ts`, `outbound.ts` rewired to `sendWithChain` (records the delivering provider), `SEND_PROVIDERS` in `.env.example`, 13 chain unit tests. Back-compat verified: unset `SEND_PROVIDERS` = the single-provider path byte-for-byte. Adversarial review surfaced three issues, all fixed: a throwing `supports()` now can't escape the chain (caught + logged); precedence documented (`SEND_PROVIDERS` is a global override — leading with the per-domain provider is unsafe since it defaults to `log`); and a **pre-existing latent bug** — outbound jobs had BullMQ's default `attempts: 1`, so the worker's `attemptsMade < 5` retry path was dead code and a transient send failure dropped the mail. Fixed by giving the outbound queue `attempts: 5` + exponential backoff (`packages/queue`). Deferred: a queryable `messages.provider` column (delivering provider currently rides the headers JSONB + webhook payload).

The design below is retained for reference.

**Goal:** send outbound mail through an *ordered chain* of providers with automatic failover and per-request capability negotiation, instead of a single hard-selected provider. Back-compatible: unset config → today's single-provider behavior.

### Current state
- `apps/worker/src/providers/factory.ts` — `getProvider(name)` returns one `IOutboundProvider`; `resolveProviderName()` reads `DEFAULT_OUTBOUND_PROVIDER`.
- `apps/worker/src/providers/types.ts` — `IOutboundProvider { name; send(msg) }`.
- `apps/worker/src/workers/outbound.ts` — the outbound worker calls `getProvider(name).send(msg)` once.
- 9 adapters: resend/ses/postmark/mailgun/sendgrid/brevo/smtp/cloudflare/log.

### Design (ponytail — smallest correct)
- Extend `IOutboundProvider` with an **optional** `supports?(msg): boolean` (default true). Adapters that can't do a given message (e.g. attachments, bcc, custom headers) return false and are skipped.
- New `apps/worker/src/providers/chain.ts`:
  - `resolveProviderChain(): ProviderName[]` — reads `SEND_PROVIDERS` (comma-separated, ordered) directly from `process.env` (mirroring how the factory already reads env); falls back to `[resolveProviderName()]` when unset (single-provider back-compat).
  - `sendWithChain(msg): Promise<SendResult & { provider: string }>` — iterate the chain; skip providers whose `supports(msg)` is false; try `send()`; on error push `{provider, error}` to an `attempts` log and continue; return the first success (tagging which provider delivered). If none supported → `UnsupportedFeatureError`; if all supported ones failed → `AllProvidersFailedError` with the `attempts` log.
- `apps/worker/src/workers/outbound.ts` — call `sendWithChain(msg)` instead of a single `getProvider`; persist the delivering provider on the outbound message row (the `provider` column) for observability.
- Config: read `SEND_PROVIDERS` via `process.env` in the chain resolver (no zod schema change strictly needed; add it to `.env.example` + optionally the schema for docs).

### Non-goals
- Circuit breaker / adaptive reordering (remember failing providers, skip for N minutes) — a good *later* enhancement the study flagged; **not** in v1. Fixed-order try-in-sequence first.
- Retries within a provider (BullMQ already retries the job).

### Definition of done
- `SEND_PROVIDERS="resend,sendgrid"` → tries resend, on failure tries sendgrid; the delivering provider is recorded; a message no provider supports fails clearly; all-fail surfaces the `attempts` log.
- `SEND_PROVIDERS` unset → byte-for-byte current behavior (chain of one = `DEFAULT_OUTBOUND_PROVIDER`).
- Existing outbound tests stay green.

### Testing & validation
- Unit (pure, fake providers injected): (a) first provider succeeds → used, no fallback; (b) first throws → second used, attempts logged; (c) a provider whose `supports()` is false is skipped; (d) all fail → `AllProvidersFailedError` with the full attempts log; (e) none supports → `UnsupportedFeatureError`.
- Back-compat: unset `SEND_PROVIDERS` resolves to the single default.
- Integration (existing outbound path via the `log`/mailpit provider) stays green.

---

## Borrows #2–#5 — SHIPPED
- **#2 agent-onboarding doc** — `docs/agent-guide.md`: one deterministic 6-step path (install → onboard → send → receive → wait-for-code → search) with CLI + TS/Py SDK + raw HTTP side by side.
- **#3 CLI/SDK DX** — a non-breaking `waitForCode(inboxId)` overload (advanced form kept), flat `myronai send` / `myronai code` aliases delegating to the nested handlers, optional single-binary compile script.
- **#4 attachment text extraction** — `attachments.search_text` (migration 0015, additive nullable); ingest extracts UTF-8 from safe types only (text/json/csv/markdown) under a 256KB cap, per-attachment isolated; folded into message search pod-safely. Adversarial review caught + fixed a **path-traversal** (attacker-controlled attachment filename) — now sanitized at ingest + contained at the storage root.
- **#5 Cloudflare Email Routing inbound adapter** — `POST /internal/inbound/cloudflare`: a shared-token (`CLOUDFLARE_INBOUND_TOKEN`, constant-time, **fails closed** on unset) endpoint that stores the raw EML and enqueues the same ingest job as the SMTP receiver, so the whole verdict/threading pipeline is reused. `docs/deploy/cloudflare-inbound.md` has the Worker snippet. Review caught + fixed the route being 401'd by the global `/internal/*` auth before its own token check (narrow path bypass added).

### Still backlog
- **Circuit breaker** for the provider chain (adaptive skip of a consistently-failing provider) — the flagged v2 of #1.
- Hybrid weighted-FTS + substring fallback for short tokens (codes/addresses) was noted but not built.
