# Plan: Pluggable Spam & Virus Protection (→ AI-powered filtering)

**Status:** Phases 0–6 (code) shipped.

**Phases 3 + 5 — shipped:** DNSBL (`scanners/dnsbl.ts`) — reverses the connecting IPv4, queries each `SPAM_DNSBLS` zone via `node:dns`, flags by number of listing zones, skips private/loopback IPs (reuses core `isPrivateIp`), fail-open. LLM second-stage (`scanners/llm.ts`) — self-gated on `SPAM_LLM_ENABLED` + `ANTHROPIC_API_KEY`, calls the Anthropic Messages API → `{spam|ham, reasons[]}`, cost-guarded (content-hash cache + per-UTC-day cap), fail-open. Both are `flag` (segregate), registered in the scanner registry, with 15 unit tests (mocked resolver / mocked LLM). Fixed the off-switch (`SPAM_LLM_ENABLED` was `z.coerce.boolean`, which coerces `"false"`→`true`). **Deferred:** true uncertain-band gating on the live composite score (LLM self-gates today; `SPAM_LLM_UNCERTAIN_MIN/MAX` wired but unconsumed); cross-process daily-cap/cache (per-worker in-memory today).

**Phase 6 (feedback loop + observability) — shipped:** a `spam_feedback` ledger (migration 0013) written on the human spam-label toggle (PATCH + batch-update paths, **fail-open** — a feedback/redis error never blocks the user action); the embedding centroid query unions the latest human feedback (a "not spam" strongly overrides the baseline verdict/label signal); cross-process **cache invalidation** via a redis channel the API publishes and the worker subscribes to (long-lived subscriber, `enableReadyCheck` fix), so marking spam retrains promptly. Observability: `messages.scanner_results` jsonb (migration 0014, additive nullable) persisted from `classifyInbound` scans, exposed via the serializer + contracts, surfaced as a **"why flagged"** chip row + verdict badge in the thread reader; spam/blocked/unauthenticated verdict counts added to `/v1/metrics/usage` (pod-scoped). Adversarial review caught + fixed a real bug (the feedback insert wasn't fail-open → could 500 the action / abort a batch mid-loop). **Deferred:** dedicated message-level `POST /v1/messages/:id/spam`+`/not-spam` endpoints (so `spam_feedback.message_id` is populated); a DB integration test for the mark→feedback round-trip + the redis invalidation.

**Phase 4 (embedding AI classifier) — shipped:** pure `classifyByCentroid`/`cosineSimilarity`/`averageVectors` in `packages/core/src/centroid.ts` (unit-tested); `EmbeddingScanner` (`apps/worker/src/lib/scanners/embedding.ts`) embeds the incoming message via the SAME plaintext recipe as `message_embeddings`, builds per-org spam/ham centroids (verdict='spam' OR label 'spam' vs clean; bounded 300-sample, TTL-cached), returns **no verdict on cold start** (< `SPAM_EMBEDDING_MIN_SAMPLES`), flags on cosine-margin ≥ `SPAM_EMBEDDING_THRESHOLD`; fail-open; enabled via `SPAM_SCANNERS=…,embedding`; self-gates on the embeddings provider. `ScanContext` gained optional `subject/text/org_id` (ingest fills from its already-parsed message — no re-parse). Adversarial review caught + fixed a real bug: the query used an HTML fallback the centroids never saw. Known lows: idle-org cache doesn't evict; threshold default (0.05) needs corpus calibration → ties into Phase 6.
**Owner:** —
**Scope:** inbound scanning only. Outbound abuse controls (rate limits, suppression, approval policies) already exist and are out of scope here.

**Decisions (locked)**
- Build order: **Phase 0 (interface) + Phase 1 (Rspamd) first** — done.
- AI classifier (Phase 4): **embedding-based** (reuse pgvector) is the committed primary; LLM (Phase 5) stays deferred/second-stage.
- Confirmed spam → **flag/segregate** (reversible); virus → **reject**. Default off (`SPAM_SCANNERS=""`; back-compat: `RSPAMD_URL` alone still enables Rspamd).
- **`scanner_results` DB column deferred**: shipped the interface without persisting per-scanner labels/score. `reduceScans` returns them and they're available on `classifyInbound`; persist when the UI (Phase 6) or a second scanner (Phase 2) actually consumes them. ponytail cut — one scanner doesn't justify a migration yet.

**Shipped in this pass**
- `apps/worker/src/lib/scanners/{types,rspamd,registry}.ts` — `Scanner` interface, Rspamd scanner (now forwards IP/HELO/From), env-driven registry.
- `packages/core/src/verdict.ts` — `ScanResult` + pure `reduceScans()` (virus > spam, score tie-break, label union) + 3 unit tests.
- `apps/worker/src/lib/verdict.ts` — `classifyInbound()` runs the scanner chain; old inline `scanSpam` removed.
- `SPAM_SCANNERS`/`RSPAMD_URL` in config + `.env.example`; Rspamd `--profile antispam` in `docker/docker-compose.yml`.
- **Phase 2 (ClamAV):** `scanners/clamav.ts` (clamd INSTREAM over TCP) + pure `parseClamavReply()` in core (unit-tested); `CLAMAV_HOST`/`CLAMAV_PORT` config; `clamav` in the `antispam` compose profile. Virus → `action:"reject"`: ingest **drops the message without storing** and emits `message.received.rejected`. ponytail deviation: reused `SPAM_SCANNERS` (accepts `clamav`) instead of a separate `VIRUS_SCANNER` env — the reducer already prioritizes virus, so a second env earned nothing. The rejected raw EML is left in object storage (no message row); add a TTL sweep if that becomes a concern.

---

## 1. Summary & goals

Make inbound spam/virus protection a **lean adapter interface** with pluggable scanners, ship a batteries-included default (Rspamd), and leave a clean path to an **AI-powered classifier** that reuses the pgvector/embeddings infrastructure already in the stack.

**Goals**
- One interface, many scanners — add a scanner the same way you add an outbound provider today.
- Zero behavior change by default (`none` scanner → current behavior).
- Batteries-included real protection behind a single flag (Rspamd + ClamAV compose profile).
- Explainability: every verdict carries *why* (labels/score), surfaced to the human approvals queue.
- A drop-in slot for an embedding- and/or LLM-based classifier with no ingest-pipeline changes.

**Non-goals**
- Becoming a full mail-security appliance (quarantine release workflows, outbound DLP, encryption gateways).
- Outbound content filtering.
- Replacing Rspamd's internals — we orchestrate scanners, we don't reimplement them.

## 2. Current state (what exists today)

- `apps/worker/src/lib/verdict.ts` — `classifyInbound()` runs SPF/DKIM/DMARC via `mailauth`, plus a single hardcoded `scanSpam()` that POSTs to `${RSPAMD_URL}/checkv2` when `RSPAMD_URL` is set (off by default).
- `packages/core/src/verdict.ts` — `verdictFromAuth()` (pure decision: `spam | unauthenticated | null`).
- `apps/worker/src/workers/ingest.ts` — calls `classifyInbound()`, stores `verdict` + `auth_results` on `messages`, tags the thread with a system label, and emits `message.received.{spam,blocked,unauthenticated}`.
- Verdicts segregate mail (excluded from default list; `include_*` flags reveal them). Blocked = allow/block lists.
- Existing precedent to mirror: `apps/worker/src/providers/` — nine outbound providers behind `IOutboundProvider`, selected by config. **The spam scanner interface copies this exact pattern.**
- Existing infra to reuse for AI: `packages/core/src/embeddings.ts` + `message_embeddings` (pgvector) + OpenAI embeddings worker.

## 3. Design principles

- **Adapter, not framework.** An interface + an env-selected factory. No dynamic runtime plugin discovery, no per-plugin npm packages, no config DSL. (Ponytail: the smallest thing that lets someone drop in a scanner.)
- **Fail-open.** A scanner that errors or times out yields no verdict — mail is never lost because a scanner is down. (Matches the current `.catch(() => …)` behavior.)
- **Default off.** `SPAM_SCANNERS=""` → the `none` path → today's behavior exactly. Opt in explicitly.
- **Cheap → expensive ordering.** DNSBL/auth (cheap) before Rspamd (medium) before LLM (expensive); short-circuit on a confident reject.
- **Explainable.** Verdicts carry `score` + `labels` so a human sees *why* something was flagged.

## 4. Architecture

### 4.1 Interface (`apps/worker/src/lib/scanners/types.ts`)

```ts
export type ScanVerdict = "spam" | "virus" | null;

export interface ScanResult {
  verdict: ScanVerdict;         // strongest signal from this scanner
  score?: number;               // 0..1 normalized confidence (optional)
  action?: "reject" | "flag";   // reject = never deliver (virus); flag = segregate
  labels?: string[];            // e.g. ["dnsbl:spamhaus", "bayes:0.98", "gtube"]
  scanner: string;              // which scanner produced this
}

export interface Scanner {
  readonly name: string;
  scan(raw: Buffer, ctx: ScanContext): Promise<ScanResult>;
}

export interface ScanContext {
  from: string;
  helo?: string;
  ip?: string;
  inbox: { id: string; org_id: string; email_address: string };
  authResults?: { spf?: string; dkim?: string; dmarc?: string };
}
```

### 4.2 Pipeline

`classifyInbound()` becomes: run the configured scanner chain (via a registry), reduce results to a final verdict, and merge with the existing auth verdict (`verdictFromAuth`). Reduction rule: any `action:"reject"` wins (virus/confirmed-spam → drop or hard-segregate); otherwise the highest-severity `flag` verdict wins; ties broken by score. The pure reduction lives in `packages/core/src/verdict.ts` so it's unit-testable without infra.

### 4.3 Config (`packages/config/src/index.ts`)

- `SPAM_SCANNERS` — comma-separated ordered list, default `""`. e.g. `"dnsbl,rspamd"`.
- `VIRUS_SCANNER` — default `""`. e.g. `"clamav"`.
- `RSPAMD_URL` (exists), `CLAMAV_HOST`/`CLAMAV_PORT`, `SPAM_DNSBLS` (comma list of zones).
- `SPAM_LLM_ENABLED`, `SPAM_EMBEDDING_ENABLED`, thresholds (`SPAM_FLAG_SCORE`, `SPAM_LLM_UNCERTAIN_BAND`).
- Per-org override lives in `orgs.settings.spam` (thresholds + enabled scanners), read at scan time; env is the default.

### 4.4 Data model

- `messages.verdict` + `messages.auth_results` — exist. Add **`messages.scanner_results jsonb`** (array of `ScanResult`) for observability/explainability.
- New table **`spam_feedback`** (`id, org_id, message_id, label: spam|ham, source: human|auto, created_at`) — the training/feedback ledger for the AI phases and for "mark as spam/not spam".
- (Phase 4+) reuse `message_embeddings`; optionally a small **`spam_centroids`** cache per org.

### 4.5 Admin/observability surface

- Action: **mark as spam / not spam** (`POST /v1/messages/:id/spam` / `/not-spam`) → writes `spam_feedback`, re-labels the thread, and (Phase 6) feeds retraining + optional sender suppression.
- Org settings page: enabled scanners + thresholds.
- Metrics: scan verdict counts + per-scanner hit rate (extend `/v1/metrics`).
- Approvals queue + thread view: show `scanner_results` labels ("why flagged").

---

## Phases

Each phase is independently shippable and leaves the suite green. Phases 0–2 are the foundation + batteries-included; 3 is a cheap win; 4–5 are the AI differentiator; 6 is the operational loop.

### Phase 0 — Scanner interface + refactor the Rspamd hook

**Reasoning.** Establish the seam before adding scanners. Refactoring the existing single `scanSpam()` into `Scanner`/registry is small and makes everything after it additive. Mirrors the outbound-provider pattern so it's idiomatic, not novel.

**Tasks**
- `apps/worker/src/lib/scanners/{types,registry,noop,rspamd}.ts` — interface, an env-driven registry/factory, a `none` scanner, and the existing Rspamd call moved into `rspamd.ts` (normalize `action`→`ScanResult`, add GTUBE-friendly label parsing).
- `packages/core/src/verdict.ts` — add a pure `reduceScanResults(results, authResults): { verdict, action, score, labels }`.
- `apps/worker/src/lib/verdict.ts` — `classifyInbound()` calls the registry chain + `reduceScanResults`.
- `apps/worker/src/workers/ingest.ts` — persist `scanner_results`; honor `action:"reject"` (drop/hard-segregate) vs `flag`.
- `packages/config/src/index.ts` — `SPAM_SCANNERS` (default `""`), keep `RSPAMD_URL`.
- Migration: `messages.scanner_results jsonb`.

**Definition of done**
- `SPAM_SCANNERS=""` → byte-for-byte current behavior; full existing suite green.
- `SPAM_SCANNERS="rspamd"` + `RSPAMD_URL` set → produces the same spam verdict as today, now via the interface, with `scanner_results` populated.
- Adding a scanner requires only a new file implementing `Scanner` + registry entry (documented).

**Testing & validation**
- Unit: registry selection from env; `reduceScanResults` (reject > flag > null; score tie-break); a `FakeScanner` drives the pipeline with no infra.
- Unit: `noop` returns `{verdict:null}`; fail-open (throwing scanner → null, mail still stored).
- Integration: existing P1.3 verdict tests still pass unchanged.

### Phase 1 — Rspamd scanner + compose profile (batteries-included)

**Reasoning.** Rspamd is a full anti-spam suite (Bayesian, RBLs, fuzzy, SPF/DKIM/DMARC, greylisting, *neural module*). Making it one-flag-on is the "real spam protection out of the box" story.

**Tasks**
- Harden `rspamd.ts`: timeouts, symbol/label extraction, score normalization, map `reject`→`action:reject`, `add header`/`rewrite subject`→`flag`.
- `docker/docker-compose.yml` — `--profile antispam` service `rspamd` (+ redis dependency it needs) with a minimal config volume.
- `docs/deliverability.md` / `docs/self-hosting.md` — "turn on spam protection: `docker compose --profile antispam up`, set `SPAM_SCANNERS=rspamd`".

**Definition of done**
- `docker compose --profile antispam up` + `SPAM_SCANNERS=rspamd` → inbound mail is scored; a **GTUBE** test message is flagged `spam` with Rspamd labels in `scanner_results`; clean mail is unaffected.

**Testing & validation**
- Integration (new compose profile in CI or a tagged job): send the **GTUBE** string via the SMTP receiver → assert `verdict=spam`, hidden from default list, visible with `include_spam`, `message.received.spam` fired, labels present.
- Send a normal message → `verdict=null`, delivered.
- Load/latency sanity: scan adds < ~100ms p50 on a local Rspamd.

### Phase 2 — ClamAV virus scanner (same interface)

**Reasoning.** Spam ≠ virus. Viruses should be rejected outright (never stored/delivered), which the `action:"reject"` path already supports. Same plug shape → cheap to add.

**Tasks**
- `apps/worker/src/lib/scanners/clamav.ts` — INSTREAM to `clamd` over TCP (`CLAMAV_HOST/PORT`), map a hit → `{verdict:"virus", action:"reject"}`.
- `VIRUS_SCANNER` env; run virus scanners first (reject short-circuits).
- `docker/docker-compose.yml` `antispam` profile — add `clamav/clamd`.

**Definition of done**
- With ClamAV enabled, an **EICAR** test attachment is rejected at ingest (not stored), a `message.received.rejected`/virus event fires, and the sender optionally lands on the suppression/block path. Clean mail unaffected.

**Testing & validation**
- Integration: send EICAR → assert message not stored + reject event. Send clean attachment → stored.
- Unit: clamd response parsing (`FOUND` vs `OK`) with a fake socket.

### Phase 3 — DNSBL cheap-gate scanner (optional)

**Reasoning.** A DNSBL lookup on the connecting IP is the cheapest possible signal and a good first gate even without Rspamd. Deterministic to reason about; easy to run standalone.

**Tasks**
- `apps/worker/src/lib/scanners/dnsbl.ts` — reverse the client IP, query each `SPAM_DNSBLS` zone; a listing → `flag` with `dnsbl:<zone>` label + score by how many zones list it.
- Requires the client IP (already forwarded from `smtp-inbound` → ingest as `client_ip`).

**Definition of done**
- `SPAM_SCANNERS="dnsbl"` flags mail from an IP listed on a configured zone; localhost/private IPs are skipped (dev).

**Testing & validation**
- Unit: mock the resolver — listed IP → flag; clean IP → null; private IP → skipped. (No live DNS in CI.)

### Phase 4 — Embedding-based AI classifier (leverages pgvector)

**Reasoning.** The differentiator, and cheap because the infra exists. We already embed messages into pgvector; a classifier over those vectors costs a fraction of an LLM call and improves as feedback accrues. This is the "AI-powered spam filter" without new infrastructure.

**Tasks**
- `apps/worker/src/lib/scanners/embedding.ts` — embed the message (reuse `packages/core/src/embeddings.ts`), score against the org's spam/ham sets. v1: centroid cosine distance (spam-centroid vs ham-centroid) from `spam_feedback`-labeled embeddings; v2: kNN over labeled vectors or a small logistic head.
- Training data from `spam_feedback` (Phase 6 supplies human labels; bootstrap from Rspamd verdicts + confirmed bounces).
- Pure scoring math in `packages/core` (`classifyByCentroid(vec, spamCentroid, hamCentroid)`) for unit testing; the worker does the I/O.
- Graceful no-op when embeddings are disabled (no `OPENAI_API_KEY`) or when there's insufficient labeled data.

**Definition of done**
- With embeddings enabled + a labeled corpus, the scanner returns a calibrated `score`; enabling it as a `flag` scanner measurably separates a held-out spam/ham set (report precision/recall in the test).

**Testing & validation**
- Unit: `classifyByCentroid` with synthetic vectors — spam-like vector scores high, ham-like low, empty corpus → null.
- Integration (behind `SPAM_EMBEDDING_ENABLED`, needs an embeddings provider): seed a small labeled set, classify a held-out set, assert precision/recall over a threshold. Skips cleanly without a provider.

### Phase 5 — LLM classifier (second-stage, uncertain band)

**Reasoning.** Reserve the expensive call for the gray zone where cheap scanners disagree. LLM adds accuracy on hard cases **and** explainability ("impersonation + urgency + mismatched reply-to") — exactly what a human reviewing the approvals queue wants.

**Tasks**
- `apps/worker/src/lib/scanners/llm.ts` — only invoked when the composite score is within `SPAM_LLM_UNCERTAIN_BAND`. Prompt an LLM (provider-agnostic; default to the latest Claude model via the API) with the message → `{spam|ham, confidence, reasons[]}`; map to `ScanResult` with `labels` = reasons.
- Cost guards: per-org daily cap, only-on-uncertainty gating, cache by content hash.
- Surface `reasons` in the thread view + approvals queue.

**Definition of done**
- Uncertain-band messages get an LLM verdict + human-readable reasons in `scanner_results`; confident cases never call the LLM; a daily cap halts spend.

**Testing & validation**
- Unit: gating logic (only within band), cap enforcement, response parsing — with a mocked LLM.
- Integration (flagged, opt-in): a crafted phishing sample gets `spam` + non-empty reasons.

### Phase 6 — Feedback loop, admin config & observability

**Reasoning.** Spam filtering is only as good as its feedback. Close the loop: humans mark spam/ham, that trains the AI phases and tunes thresholds, and operators can see what's happening.

**Tasks**
- API: `POST /v1/messages/:id/spam` and `/not-spam` → write `spam_feedback`, re-label, optionally suppress/allow the sender. Pod-scoped (goes through `checkInboxAccess`).
- Web: "Mark as spam / not spam" in the thread view; a `Spam` folder (filter on the `spam` label / `include_spam`); "why flagged" from `scanner_results` in the thread + approvals queue.
- Org settings: enabled scanners + thresholds (`orgs.settings.spam`), read at scan time.
- Metrics: extend `/v1/metrics` with scan verdict + per-scanner hit-rate series; pod-scoped like the rest.
- Retraining hook: `spam_feedback` changes invalidate the org's embedding centroids (Phase 4).

**Definition of done**
- Marking a message spam moves it to the spam view, records feedback, and (with Phase 4 on) shifts the classifier; operators can see verdict/scanner metrics; per-org config actually takes effect.

**Testing & validation**
- Integration: mark-as-spam → thread re-labeled + `spam_feedback` row + excluded from default list; mark-as-not-spam reverses it. Pod isolation: a pod key can't mark another pod's message.
- Unit: org-settings threshold override changes the reduction outcome for a fixed set of `ScanResult`s.

---

## 5. Rollout & backward compatibility

- Every phase defaults **off** (`SPAM_SCANNERS=""`, `VIRUS_SCANNER=""`) → no behavior change; existing 60+ tests stay green.
- Ship the migration (`scanner_results`, `spam_feedback`) in Phase 0 even though it's populated later — additive, nullable.
- Compose `antispam` profile is opt-in; the default `docker compose up` is unchanged.
- Document the on-switch in `docs/deliverability.md` with a one-command enable.

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| A scanner outage blocks ingest | Fail-open (errors/timeouts → null verdict); mail is never lost. |
| Rspamd/ClamAV add latency | Cheap scanners first + short-circuit; scanners run in the worker, off the SMTP hot path; timeouts. |
| False positives hide real mail | `flag` segregates (doesn't drop); `include_*` + Spam folder always reveal; only virus/confirmed-spam `reject`s; human mark-as-not-spam feedback. |
| LLM cost blowup | Uncertain-band gating + per-org daily cap + content-hash cache. |
| Cross-pod leakage of feedback/metrics | Route everything through `checkInboxAccess`/`effectiveInboxIds` (pod isolation already enforced + adversarially tested). |
| Training data poisoning | Feedback is org-scoped; bootstrap from Rspamd/bounces, not raw user input alone. |

## 7. Open questions

- Reject vs hard-segregate for confirmed spam (not just virus)? Default: segregate spam, reject virus — revisit per-org.
- Where do org spam thresholds live long-term — `orgs.settings.spam` (proposed) vs a dedicated table?
- Should the embedding classifier be global-with-org-override or strictly per-org? (Start per-org; cold-start uses Rspamd.)
- Greylisting: handle in Rspamd, or as a first-class scanner action? (Lean: let Rspamd own it.)

## 8. Suggested sequencing

Phase 0 → 1 (foundation + batteries-included; immediate value) → 6-lite (mark-as-spam + Spam folder; makes flags actionable) → 2 (virus) → 3 (dnsbl) → 4 (embedding AI) → 5 (LLM) → 6-full (retraining + metrics).
