# MyronAI Documentation

**Agent-native email you self-host.** MyronAI is a provider-agnostic control
plane that gives AI agents real email inboxes — send, receive, extract
verification codes, thread replies — through a scoped REST API, while humans
keep control via declarative **human-in-the-loop approval policies** and a
Linear-style web UI.

It is an open-source, self-hostable alternative to hosted agent-email services.
You bring your own Postgres, Valkey (Redis), object storage, and outbound mail
provider; MyronAI orchestrates inboxes, threading, approvals, webhooks, and the
agent-facing SDK/MCP/CLI surfaces on top. Deliverability reputation stays with
the provider *you* choose — MyronAI is the control plane, not the mail relay.

## The 30-second pitch

- **Self-hosted** — one `docker compose up` brings up the whole stack.
- **Provider-agnostic** — outbound routes through log (dev), Resend, Postmark,
  Mailgun, SendGrid, Brevo, AWS SES, any SMTP relay, or Cloudflare Email
  Service, selected per-domain. Inbound is a self-hosted SMTP daemon.
- **Agent-native** — TypeScript SDK, Python SDK, MCP server, and a CLI, plus a
  live machine spec at `/openapi.json` and `/llms.txt`.
- **Human-in-the-loop** — the default `agent` API-key preset has no
  `messages:send` scope, so agent sends become `pending_approval` drafts routed
  through a declarative policy engine for a human to approve, edit, or reject.

## Pages

| Page | What's in it |
|---|---|
| [Quickstart](./quickstart.md) | `docker compose up`, onboard an agent, send + read a code with zero external setup |
| [Agent guide](./agent-guide.md) | The 6-step agent path — install → onboard → send → receive → wait-for-code → search — with CLI + TS SDK + Py SDK + HTTP side-by-side |
| [Self-hosting](./self-hosting.md) | Architecture, required env, Postgres/Valkey/S3, running the services, scaling, backups |
| [Providers](./providers.md) | Per-provider outbound setup (log, Resend, Postmark, Mailgun, SendGrid, Brevo, SES, SMTP relay, Cloudflare) |
| [Deliverability](./deliverability.md) | SPF/DKIM/DMARC, adding + verifying a domain, DKIM rotation, SRS/return-path, warm-up, inbox placement |
| [API reference](./api-reference.md) | Auth, pagination, idempotency, and the grouped endpoint list |
| [SDKs](./sdk.md) | `@myronai/sdk` (TypeScript) and `myronai` (Python), including `waitForCode` and `subscribe` |
| [MCP server](./mcp.md) | Configuring the MCP server, the tool list, Claude Desktop / Cursor snippets |
| [CLI](./cli.md) | The `myronai` command reference |
| [Cookbook](./cookbook.md) | Four runnable examples: verification codes, notifications, approvals, scheduled send |

### Deployment recipes

| Target | Recipe |
|---|---|
| [Docker Compose](./deploy/docker.md) | The bundled `docker/docker-compose.yml` stack, exposing API + inbound SMTP |
| [Railway](./deploy/railway.md) | Managed Postgres/Redis + services, public API domain |
| [Render](./deploy/render.md) | Web service + private services + managed Postgres/Redis |
| [Fly.io](./deploy/fly.md) | Fly apps, Postgres/Redis, TCP service for inbound SMTP |
| [Kubernetes (Helm)](./deploy/kubernetes.md) | The `charts/myronai` umbrella chart; external datastores, L4 LoadBalancer on port 25 for inbound SMTP |

## A note on ports

The bundled Docker stack publishes:

| Service | Port |
|---|---|
| API (HTTP + WebSocket) | `8787` |
| Web UI | `5173` |
| Inbound SMTP | `2525` |
| Postgres | `5432` |
| Valkey (Redis) | `6379` |
| Object storage (S3 API) | `9000` |

For a bare `pnpm dev` on the host, ports come from `.env` / `packages/config`
defaults (API `9554`, SMTP `9555`, web `9556`, S3 `9557`). Everything is
env-configurable — see [self-hosting](./self-hosting.md). The SDKs, CLI, and MCP
server default their base URL to `http://localhost:8787`, matching the Docker
stack.
