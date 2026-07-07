<p align="center">
  <img src="docs/assets/logo.svg" alt="MyronAI" width="96" height="96" />
</p>

<h1 align="center">MyronAI</h1>

<p align="center">
  Give your AI agents a real email inbox — self-hosted, open source,<br/>
  with a human approval switch.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#use-it-from-an-agent">Use from an agent</a> &nbsp;·&nbsp;
  <a href="#myronai-vs-agentmail">vs&nbsp;AgentMail</a> &nbsp;·&nbsp;
  <a href="docs/README.md">Docs</a>
</p>

<p align="center"><sub>Alpha · MIT licensed · The open alternative to <a href="https://www.agentmail.to/">AgentMail</a></sub></p>

---

> [!WARNING]
> **MyronAI is alpha.** It's feature-complete and heavily tested, but not yet battle-hardened in production. Expect rough edges, pin your version, and don't point it at anything you can't afford to break. Feedback and issues are very welcome.

## Why MyronAI

AI agents need email — to sign up for services, read verification codes, send notifications, and talk to humans. Managed services make you route all of that through someone else's cloud. MyronAI is the open, self-hosted control plane for agent email: you own the data, you bring your own sender, and every outbound action can be gated behind a human.

- **Self-hosted and open source (MIT).** Your database, your infrastructure. No per-message pricing, no lock-in.
- **Human-in-the-loop.** A declarative policy engine can hold an agent's send, reply, or forward for a human to approve, edit, or reject — the thing agent email actually needs, and no one else ships it.
- **Real two-way email.** An inbound SMTP receiver (or an optional Cloudflare Email Routing adapter — no MTA to run) plus nine outbound providers behind an automatic fallback chain. Bring your own reputation.
- **Spam & virus protection.** A pluggable scanner pipeline — Rspamd, ClamAV, DNSBL, an embedding-based AI classifier that learns from your own mail, and an optional LLM second stage — with a human "mark as spam" feedback loop.
- **Built for agents.** TypeScript and Python SDKs, an MCP server (stdio + HTTP) for Claude and Cursor, and a CLI — including a one-call `waitForCode()` that reads verification codes for you.
- **Multi-tenant.** Pods give each of your customers hard-isolated inboxes, domains, and scoped API keys.
- **A Gmail-style UI.** A fast, keyboard-driven web app: full-width mail list, multi-select bulk actions, a spam folder, pagination, and the approvals queue.
- **Deploy anywhere.** One-command Docker Compose, or a production Kubernetes Helm chart (with the port-25 SMTP LoadBalancer handled).
- **Realtime and reliable.** A WebSocket stream, HMAC-signed webhooks with retries, idempotency keys, full-text + semantic + attachment search, and custom domains with SPF, DKIM, and DMARC.

## Quick start

The whole stack — Postgres, Valkey, object storage, API, worker, inbound SMTP, and the web UI — runs with one command. No email provider is needed to start: the default `log` provider prints outbound mail to stdout.

```bash
# 1. Clone
git clone https://github.com/billiondollarsolo/myronai.git
cd myronai

# 2. Configure (only one value is required)
cp .env.example .env
# Set a strong auth secret — required; the server refuses to start without it:
#   BETTER_AUTH_SECRET=$(openssl rand -base64 48)

# 3. Boot everything (the first run auto-migrates and seeds)
cd docker && docker compose up -d
```

Then open:

| Service | URL |
|---|---|
| Web UI | `http://localhost:5173` |
| API | `http://localhost:8787` |
| Machine spec (for agents) | `http://localhost:8787/openapi.json` · `/llms.txt` |

Create an account in the web UI, or give an agent an inbox and key instantly with zero credentials:

```bash
curl -s -X POST http://localhost:8787/v1/onboard \
  -H 'content-type: application/json' -d '{"name":"my-agent"}'
# → { "email_address": "...", "api_key": "myronai_live_...", "api_url": "..." }
```

That's it — your agent now has a working email address. Full guide: [docs/quickstart.md](docs/quickstart.md).

## Use it from an agent

<details open>
<summary><b>TypeScript SDK</b></summary>

```ts
import { MyronAIClient } from "@myronai/sdk";

const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });

const inbox = await client.inboxes.create({ display_name: "Signup bot" });

// Sign up for a service, then read the verification code it emails you:
const { code } = await client.waitForCode(inbox.id, { fromDomain: "github.com" });

// Send an email (may return a pending_approval draft, depending on org policy):
await client.messages.send(inbox.id, { to: ["ceo@acme.com"], subject: "Hi", text: "…" });
```
</details>

<details>
<summary><b>Python SDK</b></summary>

```python
from myronai import MyronAIClient

client = MyronAIClient()                         # reads MYRONAI_API_KEY
inbox = await client.inboxes.create({"display_name": "Signup bot"})
code = await client.wait_for_code(inbox["id"], from_domain="github.com")
```
</details>

<details>
<summary><b>MCP server (Claude Desktop / Cursor)</b></summary>

```jsonc
{
  "mcpServers": {
    "myronai": {
      "command": "npx",
      "args": ["-y", "@myronai/mcp-server"],
      "env": { "MYRONAI_API_KEY": "myronai_live_…", "MYRONAI_API_URL": "http://localhost:8787" }
    }
  }
}
```

Your agent gets tools for `create_inbox`, `send_message`, `reply_all_message`, `wait_for_verification_code`, and more. It also runs over HTTP with `MCP_TRANSPORT=http`.
</details>

<details>
<summary><b>CLI</b></summary>

```bash
export MYRONAI_API_KEY=myronai_live_…
myronai inbox create --display-name "billing-agent"
myronai message send inbox_abc --to customer@example.com --subject "Invoice" --text "…"
myronai message wait-for-code inbox_abc --from-domain stripe.com
```
</details>

## MyronAI vs AgentMail

Both give agents email. The difference is who owns it — and whether a human can step in.

| | MyronAI | AgentMail |
|---|:---:|:---:|
| Hosting | Self-hosted, your infra | Managed SaaS |
| License | Open source (MIT) | Proprietary |
| Pricing | Free — you run it | Usage-based |
| Data ownership | Your database | Their cloud |
| Outbound sending | 9 providers, bring your own | Single managed infra |
| Human-in-the-loop approvals | ✓ policy engine | — |
| Multi-tenant (pods) + scoped keys | ✓ | ✓ |
| Inboxes · threads · drafts · labels | ✓ | ✓ |
| Reply-all · scheduled send · batch ops | ✓ | ✓ |
| Webhooks + WebSockets | ✓ | ✓ |
| MCP server | ✓ stdio + HTTP | ✓ hosted |
| SDKs | TypeScript · Python · CLI | TypeScript · Python · CLI |
| Verification-code extraction | ✓ built-in helper | build it yourself |
| Spam & virus protection | ✓ Rspamd · ClamAV · AI classifier | ✓ |
| Custom domains + DKIM/SPF/DMARC | ✓ | ✓ |
| Managed deliverability &amp; reputation | — bring your own provider | ✓ |
| IMAP access | — on the roadmap | ✓ |
| SOC 2 · EU region · dedicated IPs | — your responsibility | ✓ |

Choose MyronAI to own your agent-email stack, avoid lock-in, and put a human in the loop. Choose AgentMail if you'd rather someone else run the infrastructure and own deliverability.

## Roadmap

**Shipped**

- [x] Two-way email — inbound SMTP receiver + nine outbound providers with automatic fallback
- [x] Human-in-the-loop approval policy engine
- [x] Multi-tenant pods + scoped API keys
- [x] Spam & virus protection — Rspamd, ClamAV, DNSBL, embedding AI classifier, LLM second stage, human feedback loop
- [x] Gmail-style web UI — full-width list, multi-select bulk actions, spam folder, pagination, keyboard shortcuts
- [x] SDKs (TypeScript · Python), CLI, MCP server (stdio + HTTP), `waitForCode`
- [x] Webhooks + WebSocket stream, full-text + semantic + attachment search
- [x] Custom domains (SPF/DKIM/DMARC) + DMARC aggregate report ingestion
- [x] Deploy: Docker Compose + Kubernetes Helm chart
- [x] Cloudflare Email Routing inbound adapter (no MTA required)

**Planned**

- [ ] IMAP server (`:993`, IDLE) for legacy mail clients
- [ ] Provider-chain circuit breaker (adaptive failover)
- [ ] AI spam-filter calibration + uncertain-band LLM gating
- [ ] `kind` in-cluster CI smoke test for the Helm chart
- [ ] Single-binary CLI distribution
- [ ] Managed-deliverability recipes (dedicated IPs, warm-up)

## How it works

```
Inbound   SMTP → parse → thread → store (Postgres) → webhook + WS push
Outbound  API / SDK / MCP / CLI → approval policy ─┬─ allow            → provider → sent
                                                   └─ require_approval → human approves → sent
```

```
apps/   api · worker · smtp-inbound · web · mcp-server
packages/   db · contracts · core · config · queue · storage · sdk-ts · sdk-py
```

TypeScript end to end: a Hono API, BullMQ workers, Postgres with Drizzle, Valkey/Redis, S3-compatible storage, better-auth (password + TOTP + Google/GitHub), and a Vite/React web UI.

## Documentation

- [Quickstart](docs/quickstart.md) — up and running in a minute
- [Self-hosting](docs/self-hosting.md) · Deploy to [Docker](docs/deploy/docker.md), [Railway](docs/deploy/railway.md), [Render](docs/deploy/render.md), [Fly](docs/deploy/fly.md)
- [Outbound providers](docs/providers.md) · [Deliverability (SPF/DKIM/DMARC)](docs/deliverability.md)
- [API reference](docs/api-reference.md) · [SDKs](docs/sdk.md) · [MCP](docs/mcp.md) · [CLI](docs/cli.md) · [Cookbook](docs/cookbook.md)

## Development

```bash
pnpm install
docker compose -f docker/docker-compose.test.yml up -d   # postgres + valkey + mailpit + storage
pnpm dev            # all apps in watch mode
pnpm typecheck && pnpm build && pnpm test:unit
```

## Contributing

It's alpha and there's plenty to do — issues and pull requests are welcome. Please read [SECURITY.md](SECURITY.md) before reporting anything security-related (don't open a public issue for vulnerabilities).

## License

[MIT](LICENSE) © MyronAI. Inspired by [agentmail.to](https://www.agentmail.to/); built to be yours.
