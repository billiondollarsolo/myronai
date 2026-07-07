# MyronAI — Agent-Native Email Platform

A self-hostable, API-first email platform (inspired by [agentmail.to](https://www.agentmail.to/)) where AI agents get real email inboxes with **gated, role-based API access**, plus a **Linear-style WebUI** where humans manage their own mail, watch agent mailboxes, and **approve agent actions** through a flexible policy engine.

## Confirmed decisions

- **TypeScript end-to-end** (monorepo)
- **Node.js backend** (Hono API, smtp-server inbound, BullMQ worker)
- **Managed outbound** (Resend/SES/Postmark adapters) **+ self-hosted inbound SMTP**
- **Single-org now, multi-tenant-ready** data model (every table carries `org_id`)
- **Flexible approval-policy engine** for human-in-the-loop gating
- **Agent surfaces**: TS SDK, MCP server, Python SDK, CLI
- **Human auth**: email/password + optional TOTP MFA + OIDC/social (better-auth)

---

## Tech stack

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces + Turborepo |
| API | Hono |
| SMTP inbound | smtp-server + mailparser |
| Outbound | provider adapters (Resend/SES/Postmark) |
| DB | PostgreSQL + Drizzle ORM |
| Queue | Redis + BullMQ |
| Object storage | S3-compatible + local-fs fallback |
| Real-time | ws WebSockets + signed webhooks |
| Human auth | better-auth (password/MFA/OIDC) |
| Agent auth | API-key + scopes middleware |
| Frontend | Vite + React 19 + TanStack Router/Query |
| UI | Tailwind + shadcn/ui + Lucide |
| Validation | Zod |

---

## Monorepo structure

```
MyronAI/
├─ apps/
│  ├─ api/            # Hono REST + WebSocket server
│  ├─ smtp-inbound/   # smtp-server daemon → parse → enqueue
│  ├─ worker/         # BullMQ workers: ingest, outbound, webhooks, policy
│  ├─ web/            # Vite/React/TanStack/Lucide human UI
│  └─ mcp-server/     # MCP server for AI agents
├─ packages/
│  ├─ db/             # Drizzle schema + migrations (shared)
│  ├─ contracts/      # Zod schemas + RBAC scopes (shared)
│  ├─ config/         # eslint, tsconfig, tailwind preset
│  └─ sdk-ts/         # typed TS SDK
├─ cli/               # myronai CLI
├─ docker/            # docker-compose
└─ docs/
```

---

## Data model (multi-tenant-ready — every table has `org_id`)

- **orgs**, **users** (better-auth), **oidc_accounts**, **sessions**
- **domains** — name, dkim_selector, dkim_private_key, spf/dmarc status, outbound_provider, is_default
- **agents** — name, description, default_inbox_id, status
- **api_keys** — key_hash, prefix, scopes[], inbox_ids[], agent_id?, expires_at, last_used_at
- **inboxes** — domain_id, local_part, agent_id?, display_name, forwarding_to, allow_list[], block_list[]
- **threads** — inbox_id, subject, snippet, last_message_at, labels[], participants[]
- **messages** — thread_id, from, to[], cc[], bcc[], subject, raw_eml_ref, text_body, html_body, extracted_text, extracted_html, direction, status, message_id_header, in_reply_to, references[]
- **attachments** — message_id, filename, content_type, size, storage_key, cid
- **drafts** — inbox_id, agent_id, to/cc/bcc/subject/body, state, created_by_policy_id
- **labels** — inbox_id, name, color
- **approval_policies** — agent_id?, scope, rules(jsonb), actions[]
- **approval_requests** — policy_id, action_type, payload(jsonb), status, decided_by, decided_at, reason
- **webhooks**, **webhook_deliveries**
- **audit_log**, **pods** (multi-tenancy hook)

### RBAC scopes

- Per-key: `inbox:read`, `inbox:messages:read`, `messages:send`, `messages:reply`, `drafts:create`, `drafts:approve`, `labels:write`, `webhooks:manage`, `keys:manage`, `settings:manage`
- Presets: `reader`, `sender`, `agent`, `admin`
- Keys are scopable + inbox-restricted

---

## Approval-policy engine

- **approval_policies**: declarative JSON rules evaluated on gated actions. Conditions: `recipient_domain` (external/internal), `has_attachment`, `recipient_in_list`, `subject_matches`, `message_size_gt`, `reply_all`, `recipient_count_gt`. Effects: `require_approval`, `allow`, `deny`.
- **approval_requests**: human queue. Action → draft in `pending_approval` → human **Approve / Edit & Send / Reject** → webhook/WS notifies agent. Expiry + auto-reject configurable.

---

## Mail transport

- **Inbound**: smtp-server → mailparser → store raw EML → enqueue → thread resolution (In-Reply-To/References) → strip quoted reply history → `message.received` webhook + WS.
- **Outbound**: API → policy gate → direct send OR draft-for-approval → worker builds MIME, DKIM-signs, hands to provider, reconciles delivered/bounced/complained.
- **Idempotency**: `Idempotency-Key` header dedupes creates on `(api_key, key)`.

---

## API surface (REST + WS)

- `POST/GET/DELETE /v1/inboxes`, `GET /v1/inboxes/:id`
- `GET /v1/inboxes/:id/messages`, `POST` (send), `POST /v1/messages/:id/reply|reply-all|forward`
- `GET /v1/messages/:id`, `GET /v1/messages/search`
- `POST /v1/inboxes/:id/drafts`, `POST /v1/drafts/:id/approve|reject`
- `GET/POST/DELETE /v1/inboxes/:id/labels`
- `POST /v1/webhooks`, events: `message.received/sent/delivered/bounced/complained/rejected`, `draft.pending_approval/approved/rejected`, `thread.updated`
- `WS /v1/stream`, `GET /v1/whoami`, `POST /v1/api_keys`
- Human-only (session): `/v1/admin/*`, `/v1/approvals/*`, `/v1/agents/*`, `/v1/policies/*`

---

## Phases

1. **Phase 0 — Foundation**: repo, build, deploy, db schema, contracts, docker-compose, CI
2. **Phase 1 — Core API + inbound mail**: Hono, RBAC, api_keys, inboxes CRUD, SMTP inbound
3. **Phase 2 — Outbound + providers**: worker, Resend/SES/Postmark, DKIM, send/reply/forward
4. **Phase 3 — Auth + WebUI shell**: better-auth, Vite/React scaffold, Linear-style shell, inbox+thread views
5. **Phase 4 — Approvals engine ⭐**: policies, requests, evaluator, drafts flow, Approvals UI
6. **Phase 5 — Agent surfaces**: sdk-ts, MCP server, Python SDK, CLI
7. **Phase 6 — Real-time + polish**: WebSockets, webhooks, FTS search, attachments UI, domains, audit log, labels

## Deferred (data-model-ready, not built)
Public multi-tenant billing/quotas · advanced outbound reputation tooling · semantic/vector search · mobile app.
