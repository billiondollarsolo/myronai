# MyronAI

**Agent-native email with gated API access, a flexible human-approval engine, and a Linear-style WebUI.**

MyronAI gives AI agents real email inboxes they can send and receive through a scoped REST API, while humans manage mail, watch agent activity, and **approve outbound actions** through a fast keyboard-driven UI. Inspired by [agentmail.to](https://www.agentmail.to/), built to be self-hosted.

- 🔑 **Scoped API keys + RBAC** — keys carry `resource:action` scopes and inbox allow-lists; role presets (`reader`, `sender`, `agent`, `admin`) bundle common profiles.
- ✅ **Approval-policy engine** — declarative rules decide whether an agent's send/reply/forward needs human sign-off, is allowed, or is denied. The default `agent` role routes outbound through approvals; admins can elevate trusted agents to auto-send.
- 📨 **Real two-way email** — self-hosted inbound SMTP receiver + managed outbound providers (Resend, Postmark, Mailgun, SendGrid, Brevo, AWS SES, SMTP relay, Cloudflare Email Service). Reply history is stripped into agent-friendly `extracted_text`.
- 🖥️ **Linear-style WebUI** — Vite + React + TanStack + Tailwind + Lucide. Global ⌘K palette, dense monochrome UI, approvals queue, domains & deliverability, API key management.
- 🤖 **Agent surfaces** — TypeScript SDK, Python SDK, MCP server (for Claude/Cursor), and a CLI.
- ⚡ **Real-time** — WebSocket stream + HMAC-signed webhooks with retries and a delivery log.
- 🔁 **Idempotent** — `Idempotency-Key` header dedupes creates so agent retries don't duplicate.
- 🔐 **Real auth** — better-auth: email/password + TOTP MFA + Google/GitHub social login. Login page, enrollment with QR + backup codes.
- 🌐 **DNS verification** — RSA DKIM keypair per domain, live SPF/DKIM/DMARC checks, copy-paste records.
- 📊 **Billing & quotas** — per-org plans with monthly limits (inboxes/messages/storage), usage metering, quota middleware.
- 🔎 **Hybrid search** — Postgres FTS + pgvector semantic search (OpenAI embeddings), automatic FTS fallback.
- 🧪 **Tested** — unit tests pass (mail utils, RBAC, crypto, DNS, embeddings); integration suite ready.

## Quick start

```bash
# 1. Configure
cp .env.example .env
# edit .env — at minimum set BETTER_AUTH_SECRET and a domain

# 2. Boot everything (postgres, valkey, minio, api, worker, smtp, web)
cd docker && docker compose up -d

# 3. The first run auto-migrates + seeds. Then open:
open http://localhost:5173   # Web UI
open http://localhost:8787   # API
```

Without provider credentials, outbound mail uses the **`log`** provider (prints to stdout) — so the whole stack runs end-to-end with zero external setup.

## Architecture

```
apps/
  api/            Hono REST + WebSocket server (the core)
  smtp-inbound/   smtp-server daemon → parse → enqueue
  worker/         BullMQ workers: ingest, outbound, webhooks, housekeeping
  web/            Vite/React/TanStack/Lucide human UI
  mcp-server/     MCP server exposing tools to AI agents
packages/
  db/             Drizzle schema + migrations (Postgres) — auth, billing, pgvector
  contracts/      Zod schemas + RBAC scopes (shared source of truth)
  core/           shared mail/thread/event/dns/billing/embedding utilities
  config/         env validation + tsconfig presets
  queue/          Valkey + BullMQ wrappers (Redis-compatible)
  storage/        S3-compatible object store (local-fs fallback)
  sdk-ts/         typed TypeScript SDK
  sdk-py/         Python SDK
cli/              `myronai` CLI
docker/           Dockerfile + docker-compose
tests/            unit + integration tests (node:test)
```

### Data flow

```
Inbound:  SMTP → smtp-inbound → object storage → Valkey queue
          → worker parses → threading → Postgres → webhook + WS push

Outbound: SDK/MCP/CLI → POST /v1/messages → policy engine
          ├─ allow              → outbound worker → provider → webhook
          └─ require_approval   → draft (pending) → human approves in UI
                                                   → outbound worker → provider
```

## API (highlights)

All agent routes are under `/v1` and authenticate with `Authorization: Bearer myronai_live_…`.

| Method | Path | Scope | Notes |
|---|---|---|---|
| `GET` | `/v1/whoami` | any | verify key + see resolved scopes |
| `POST`/`GET`/`DELETE` | `/v1/inboxes` | `inbox:write`/`read`/`delete` | idempotent create |
| `GET` | `/v1/inboxes/:id/messages` | `messages:read` | thread list |
| `POST` | `/v1/inboxes/:id/messages` | `messages:send` | **policy-gated** |
| `POST` | `/v1/messages/:id/reply` | `messages:reply` | sets threading headers |
| `GET` | `/v1/messages/search?q=` | `messages:search` | Postgres FTS |
| `WS` | `/v1/stream?ticket=…` | `stream:read` | live events |
| `POST` | `/v1/drafts/:id/approve` | human session | approve/edit/reject |

See `packages/contracts/src/schemas.ts` for full request/response shapes.

## Outbound providers

Per-domain `outbound_provider` selects the sender. All read creds from env:

| Provider | Env vars |
|---|---|
| **log** (dev) | none |
| Resend | `RESEND_API_KEY` |
| Postmark | `POSTMARK_API_KEY` |
| Mailgun | `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_REGION` |
| SendGrid | `SENDGRID_API_KEY` |
| Brevo | `BREVO_API_KEY` |
| AWS SES | `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, `SES_REGION` (or ambient SDK creds) |
| SMTP relay (any SMTP server) | `SMTP_RELAY_HOST`, `SMTP_RELAY_PORT`, `SMTP_RELAY_USER`, `SMTP_RELAY_PASS` |
| Cloudflare Email Service | `CLOUDFLARE_EMAIL_PROXY_URL`, `CLOUDFLARE_EMAIL_PROXY_TOKEN` (Worker binding proxy) |

> **Note on Cloudflare:** Email Service sends from inside a Worker via `env.SEND_EMAIL.send(...)`, not over HTTP. The adapter calls a small send-proxy Worker you deploy to Cloudflare. Inbound via Cloudflare Email Routing can point at the smtp-inbound daemon.

## Using it from an agent

**TypeScript SDK**
```ts
import { MyronAIClient } from "@myronai/sdk";
const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });
const inbox = await client.inboxes.create({ display_name: "Support agent" });
// May return a pending_approval draft depending on org policy:
await client.messages.send(inbox.id, { to: ["x@y.com"], subject: "hi", text: "hello" });
```

**MCP server** (Claude Desktop / Cursor)
```jsonc
// ~/.config/claude/claude_desktop_config.json
{
  "mcpServers": {
    "myronai": {
      "command": "node",
      "args": ["path/to/myronai/apps/mcp-server/dist/index.js"],
      "env": { "MYRONAI_API_KEY": "myronai_live_..." }
    }
  }
}
```

**CLI**
```bash
export MYRONAI_API_KEY=myronai_live_...
myronai inbox create --display-name "billing-agent"
myronai message send inbox_abc --to customer@example.com --subject "Invoice" --text "..."
myronai message search "invoice"
```

**Python SDK**
```python
from myronai import MyronAIClient
client = MyronAIClient()
await client.inboxes.create({"display_name": "agent"})
```

## RBAC scopes

| Preset | What it can do |
|---|---|
| `reader` | read inboxes/messages, search, stream |
| `sender` | reader + send/reply/forward (no approval gating) |
| `agent` | sender-ish, but **no `messages:send`** → outbound routed through approvals; can create drafts + write labels |
| `admin` | everything, incl. key/webhook/policy management |

API keys can be further restricted to specific `inbox_ids`.

## Approval policies

Declarative JSON rules in `approval_policies`. Each rule has AND-ed conditions and an effect:

```jsonc
{
  "name": "Approve external + attachments",
  "scope": "org",
  "rules": [
    { "conditions": [{ "field": "recipient_is_external", "op": "true" }], "effect": "require_approval" },
    { "conditions": [{ "field": "has_attachment", "op": "true" }], "effect": "require_approval" }
  ],
  "default_effect": "allow"
}
```

Condition fields: `recipient_domain`, `recipient_is_external`, `recipient_in_list`, `subject_matches`, `has_attachment`, `reply_all`, `message_size_gt`, `recipient_count_gt`.

Effects: `require_approval` (creates a draft for the human queue), `allow`, `deny`.

## Development

```bash
pnpm install
pnpm dev          # all apps in watch mode (needs postgres + valkey running)
pnpm db:migrate   # apply migrations
pnpm db:seed      # seed org/user/domain/sample inbox
pnpm typecheck    # tsc across the monorepo
pnpm build        # build all packages/apps
```

## Status

**AgentMail parity workstream complete** — see [`PARITY_STATUS.md`](PARITY_STATUS.md) for the full matrix. Highlights added: reply-all, scheduled send, batch thread ops, inbound spam/blocked/unauthenticated verdicts (SPF/DKIM via mailauth), directional allow/block lists, richer list/search filters + highlights, metrics API, webhook inbox filtering, WS event-type filtering, SSRF-guarded attachment URLs, domain zone-files, `/openapi.json` + `/llms.txt`, and expanded CLI/MCP/SDK surfaces. Three latent bugs were fixed in passing (broken WebSocket delivery, a subscribe race, and a message-list crash).

This is a complete greenfield implementation covering Phases 0–6 of `PLAN.md` plus all the previously-deferred hardening:

- ✅ Monorepo foundation, core API with RBAC, inbound SMTP, 9 outbound providers, the approval engine, the WebUI, and all agent surfaces (TS SDK, MCP server, Python SDK, CLI).
- ✅ **Real auth (better-auth)**: email/password + sessions + TOTP MFA + Google/GitHub social login. Login page, MFA enrollment with QR + backup codes, auth-aware routing, sign-out.
- ✅ **DNS verification**: RSA DKIM keypair generation per domain, live SPF/DKIM/DMARC TXT resolution + matching, `POST /v1/admin/domains/:id/verify-dns`, UI with copy-paste records + verify button.
- ✅ **Multi-tenant billing/quotas**: `plans` + `usage_events` tables, quota middleware (`assertQuota`) wired into inbox creation, usage recording in workers, admin endpoints (`GET /v1/admin/usage`, `PUT /v1/admin/plan`, `GET /v1/admin/quota/:metric`). No plan = unlimited.
- ✅ **Semantic/vector search (pgvector)**: `message_embeddings` table, OpenAI embeddings worker (graceful no-op without `OPENAI_API_KEY`), hybrid search (FTS rank + cosine similarity) with automatic fallback to FTS-only.
- ✅ **Tests**: 15 passing unit tests (mail utils, RBAC scopes, crypto, DNS, embeddings) + integration test suite ready for `docker compose up`.

### Verification
```bash
pnpm typecheck    # clean
pnpm build        # 13/13 tasks
pnpm test:unit    # 15/15 pass
# pnpm test:integration   # after `docker compose up`
```

## License

MIT
