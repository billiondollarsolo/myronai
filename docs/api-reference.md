# API reference

The MyronAI API is a REST/JSON API served by `apps/api` (Hono). All agent routes
live under `/v1`. A live, machine-readable spec is always available — prefer it
over any static list when writing code.

- **OpenAPI 3.1**: `GET /openapi.json` — auto-derived from the live route table,
  so it never drifts from the running server.
- **llms.txt**: `GET /llms.txt` — a plain-text base URL + auth + endpoint list,
  written for agents/LLMs.

Base URL defaults to `http://localhost:8787` (Docker stack) — set `API_URL` for
your deployment.

## Authentication

Agent/API access uses a Bearer API key:

```
Authorization: Bearer myronai_live_…
```

Get a key by onboarding (`POST /v1/onboard`, no auth) or minting one in the web
UI. Verify a key and see its resolved principal/scopes:

```bash
curl http://localhost:8787/v1/whoami -H "authorization: Bearer $MYRONAI_API_KEY"
```

Human/browser routes (the web UI, approvals, most `/v1/admin/*`, policies)
authenticate with a **better-auth session cookie** — email/password + optional
TOTP MFA + Google/GitHub — under `/api/auth/*`. Those endpoints are marked
"human session" below.

### Scopes (RBAC)

Keys carry `resource:action` scopes and an optional inbox allow-list. Role
presets bundle common sets:

| Preset | Scopes (summary) |
|---|---|
| `reader` | read inboxes/messages, search, stream, metrics |
| `sender` | reader + `messages:send`/`reply`/`forward` |
| `agent` | reader + reply/forward + drafts + labels, **no `messages:send`** → sends routed through approvals |
| `admin` | all scopes, incl. keys/webhooks/policies/domains/lists/settings |

A key **without** `messages:send` (the `agent` preset) is forced through the
approval-policy engine: send attempts become `pending_approval` drafts. See the
[cookbook](./cookbook.md) for the human-in-the-loop flow.

## Conventions

### Pagination

List endpoints accept `limit` and `offset` and return `{ items, total, limit,
offset }`. The message list additionally supports **keyset (cursor) pagination**,
which is stable under concurrent writes:

```
GET /v1/inboxes/:id/messages?limit=50&page_token=<token>
```

The response includes `next_page_token` (or `null` when the page isn't full).
Pass it back as `page_token`; it takes precedence over `offset`.

### Idempotency

Creates and sends accept an `Idempotency-Key` header. Replaying the same key
returns the original response instead of creating a duplicate — so agent retries
are safe. Applies to inbox create, send, reply, reply-all, forward, and onboard.

### Send responses

Send/reply/forward return one of two shapes depending on the approval policy:

- **allowed** → `201` with the created message.
- **require_approval** → `202` with a draft (`status: "pending_approval"`, plus
  `approval_request_id`). A human then approves/edits/rejects it.

### Errors

Errors are JSON: `{ "error": { "code": "...", "message": "...", "details": ... } }`
with a matching HTTP status.

## Endpoints

Paths use `:param`; the OpenAPI spec renders them as `{param}`.

### Meta

| Method | Path | Auth |
|---|---|---|
| `GET` | `/health` | none |
| `GET` | `/openapi.json` | none |
| `GET` | `/llms.txt` | none |
| `GET` | `/v1/whoami` | key or session |

### Onboarding

| Method | Path | Auth | Notes |
|---|---|---|---|
| `POST` | `/v1/onboard` | none | Self-provision agent + inbox + key. Idempotent, IP rate-limited. |

### Inboxes

| Method | Path | Scope |
|---|---|---|
| `GET` | `/v1/inboxes` | `inbox:read` |
| `GET` | `/v1/inboxes/:id` | `inbox:read` |
| `POST` | `/v1/inboxes` | `inbox:write` (idempotent) |
| `PATCH` | `/v1/inboxes/:id` | `inbox:write` |
| `DELETE` | `/v1/inboxes/:id` | `inbox:delete` |
| `GET` | `/v1/inboxes/:id/aliases` | `inbox:read` |
| `POST` | `/v1/inboxes/:id/aliases` | human session |
| `DELETE` | `/v1/inboxes/:id/aliases/:aliasId` | human session |

### Messages

| Method | Path | Scope |
|---|---|---|
| `GET` | `/v1/inboxes/:id/messages` | `messages:read` — thread list (folder/filter/keyset paging) |
| `GET` | `/v1/messages/:id` | `messages:read` |
| `GET` | `/v1/messages/:id/raw` | `messages:read` — original `.eml` |
| `GET` | `/v1/messages/search?q=` | `messages:search` — hybrid FTS + semantic, with highlights |
| `POST` | `/v1/inboxes/:id/messages` | `messages:send` — **policy-gated** |
| `POST` | `/v1/messages/:id/reply` | `messages:reply` |
| `POST` | `/v1/messages/:id/reply-all` | `messages:reply` |
| `POST` | `/v1/messages/:id/forward` | `messages:forward` |
| `DELETE` | `/v1/messages/:id` | `messages:delete` |

### Threads

| Method | Path | Scope |
|---|---|---|
| `GET` | `/v1/threads/:tid` | `messages:read` — full thread with messages |
| `PATCH` | `/v1/threads/:id` | `messages:read` — star/archive/trash/unread + labels |
| `DELETE` | `/v1/threads/:id` | `messages:delete` — trash (or `?hard=true`) |
| `POST` | `/v1/threads/batch-get` | `messages:read` — up to 200 ids |
| `POST` | `/v1/threads/batch-update` | `messages:read` — same mutation over many threads |

### Attachments

| Method | Path | Scope |
|---|---|---|
| `GET` | `/v1/messages/:id/attachments` | `attachments:read` |
| `GET` | `/v1/messages/:id/attachments/:aid/download` | `attachments:read` |
| `GET` | `/v1/threads/:tid/attachments` | `attachments:read` |
| `GET` | `/v1/threads/:tid/attachments/:aid/download` | `attachments:read` |

### Drafts, scheduled send & approvals

| Method | Path | Auth |
|---|---|---|
| `GET` | `/v1/drafts/:id` | `drafts:read` |
| `GET` | `/v1/inboxes/:id/drafts` | human session |
| `POST` | `/v1/inboxes/:id/drafts` | `drafts:create` — supports `send_at` (scheduled) |
| `PATCH` | `/v1/drafts/:id` | `drafts:create` — edit / reschedule (`send_at`) / cancel (`send_at: null`) |
| `DELETE` | `/v1/drafts/:id` | `drafts:create` |
| `POST` | `/v1/drafts/:id/send` | `drafts:create` — send a saved draft now |
| `GET` | `/v1/approvals` | human session — the approval queue |
| `POST` | `/v1/drafts/:id/approve` | human session — approve (with optional edits) + send |
| `POST` | `/v1/drafts/:id/reject` | human session |
| `POST` | `/v1/drafts/:id/edit` | human session — edit a pending draft |

Scheduled sends (`send_at` in the future) are swept and dispatched by the
housekeeping worker.

### Approval policies (human session)

| Method | Path |
|---|---|
| `GET` | `/v1/policies` |
| `POST` | `/v1/policies` |
| `PATCH` | `/v1/policies/:id` |
| `DELETE` | `/v1/policies/:id` |

A policy has AND-ed rule conditions and an effect
(`require_approval` / `allow` / `deny`) plus a `default_effect`. Condition
fields include `recipient_domain`, `recipient_is_external`, `recipient_in_list`,
`subject_matches`, `has_attachment`, `reply_all`, `message_size_gt`,
`recipient_count_gt`.

### Labels

| Method | Path | Scope |
|---|---|---|
| `GET` | `/v1/inboxes/:id/labels` | `labels:read` |
| `POST` | `/v1/inboxes/:id/labels` | `labels:write` |
| `PATCH` | `/v1/inboxes/:id/labels/:labelId` | `labels:write` |
| `DELETE` | `/v1/inboxes/:id/labels/:labelId` | `labels:write` |

### Lists (directional allow/block)

`:direction` ∈ `send | receive | reply`, `:type` ∈ `allow | block`. Scope
`lists:manage`.

| Method | Path |
|---|---|
| `GET` / `POST` | `/v1/lists/:direction/:type` |
| `DELETE` | `/v1/lists/:direction/:type/:id` |
| `GET` / `POST` | `/v1/inboxes/:inboxId/lists/:direction/:type` |
| `DELETE` | `/v1/inboxes/:inboxId/lists/:direction/:type/:id` |

### Webhooks

Scope `webhooks:manage`. Deliveries are HMAC-signed with per-webhook secret,
retried, and logged.

| Method | Path |
|---|---|
| `GET` / `POST` | `/v1/webhooks` |
| `PATCH` / `DELETE` | `/v1/webhooks/:id` |
| `GET` | `/v1/webhooks/:id/deliveries` |
| `POST` | `/v1/webhooks/:id/deliveries/:deliveryId/redeliver` |

Optional `inbox_ids` on a webhook filters which inboxes' events it receives.

### Metrics

Scope `metrics:read`.

| Method | Path | Notes |
|---|---|---|
| `GET` | `/v1/metrics/events` | Time-bucketed event counts (`event_types`, `start`, `end`, `period`). |
| `GET` | `/v1/metrics/usage` | Point-in-time counters (`message_count`, `thread_count`, `inbox_count`, `storage_bytes`). |

### Streaming

| Method | Path | Scope |
|---|---|---|
| `WS` | `/v1/stream?ticket=<api_key>` | `stream:read` — live events; send a `subscribe` frame with `inbox_id` + `event_types` |

### Admin / domains & billing (human session)

| Method | Path | Notes |
|---|---|---|
| `GET` / `POST` | `/v1/admin/domains` | list / add (add generates DKIM keypair) |
| `PATCH` | `/v1/admin/domains/:id` | `outbound_provider`, `is_default`, `return_path_domain` |
| `GET` | `/v1/admin/domains/:id/records` | DNS records to publish |
| `GET` | `/v1/admin/domains/:id/zone-file` | BIND zone file |
| `POST` | `/v1/admin/domains/:id/verify-dns` | live SPF/DKIM/DMARC check |
| `POST` | `/v1/admin/domains/:id/rotate-dkim` | rotate DKIM key + selector |
| `POST` | `/v1/admin/domains/:id/catch-all` | set catch-all inbox |
| `GET` | `/v1/admin/usage` · `/v1/admin/plan` · `/v1/admin/quota/:metric` | billing/quotas |
| `PUT` | `/v1/admin/plan` | set the org plan (limits) |
| `GET` | `/v1/admin/stats` · `/v1/admin/audit` · `/v1/admin/events` | overview / audit / event log |
| `GET`/`POST`/`DELETE` | `/v1/admin/suppressions` | bounce/complaint suppression list |
| `GET` | `/v1/admin/dmarc-reports` · `/v1/admin/dmarc-reports/:id` | ingested DMARC aggregate reports |
| `GET`/`PATCH` | `/v1/admin/org-settings` · `/v1/admin/audit-settings` | org + audit/retention settings |

> The exact, current set is always `GET /openapi.json`. This table is a
> human-friendly grouping of the same routes.
