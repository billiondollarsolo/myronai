<p align="center">
  <img src="docs/assets/logo.svg" alt="MyronAI" width="112" height="112" />
</p>

<h1 align="center">MyronAI</h1>

<p align="center">
  <strong>Give your AI agents a real email inbox — self-hosted, open source, with a human approval switch.</strong>
</p>

<p align="center">
  Create inboxes, send &amp; receive email, read verification codes, and keep a human in the loop —<br/>
  all from a REST API, SDKs, an MCP server, or a CLI. The open alternative to <a href="https://www.agentmail.to/">AgentMail</a>.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-alpha-orange" alt="Alpha" />
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" />
  <img src="https://img.shields.io/badge/self--hosted-100%25-6366f1" alt="Self-hosted" />
  <img src="https://img.shields.io/badge/PRs-welcome-brightgreen" alt="PRs welcome" />
</p>

<p align="center">
  <a href="#-quick-start-60-seconds">Quick start</a> ·
  <a href="#-use-it-from-an-agent">Use from an agent</a> ·
  <a href="#-myronai-vs-agentmail">vs AgentMail</a> ·
  <a href="docs/README.md">Docs</a>
</p>

---

> [!WARNING]
> **MyronAI is alpha.** It's feature-complete and heavily tested, but it hasn't been battle-hardened in production yet. Expect rough edges, pin your version, and don't point it at anything you can't afford to break. Feedback and issues very welcome.

## Why MyronAI?

AI agents need email — to sign up for services, read verification codes, send notifications, and talk to humans. Managed services make you route all of that through someone else's cloud. **MyronAI is the open, self-hosted control plane for agent email:** you own the data, you bring your own sender, and every outbound action can be gated behind a human.

- 🔐 **Self-hosted &amp; open source (MIT).** Your database, your infrastructure, no per-message pricing, no lock-in.
- 🧑‍⚖️ **Human-in-the-loop.** A declarative policy engine can hold an agent's send/reply/forward for a human to **approve, edit, or reject** — the thing agent email actually needs and no one else ships.
- 📨 **Real two-way email.** Inbound SMTP receiver + **9 outbound providers** (Resend, Postmark, Mailgun, SendGrid, Brevo, SES, SMTP relay, Cloudflare, or a local `log` provider). Bring your own reputation.
- 🤖 **Built for agents.** TypeScript &amp; Python SDKs, an **MCP server** (stdio + HTTP) for Claude/Cursor, and a CLI — including a one-call `waitForCode()` that reads verification codes for you.
- 🏢 **Multi-tenant.** Pods give each of your customers hard-isolated inboxes, domains, and scoped API keys.
- 🖥️ **A real UI.** A fast, keyboard-driven web app for humans to read mail, watch agent activity, and clear the approvals queue.
- ⚡ **Realtime + reliable.** WebSocket stream, HMAC-signed webhooks with retries, idempotency keys, full-text + semantic search, custom domains with SPF/DKIM/DMARC.

## 🚀 Quick start (60 seconds)

The whole stack — Postgres, Valkey, object storage, API, worker, inbound SMTP, and the web UI — runs with one command. No email provider needed to start: the default `log` provider prints outbound mail to stdout.

```bash
# 1. Clone
git clone https://github.com/billiondollarsolo/myronai.git
cd myronai

# 2. Configure (only one value is required)
cp .env.example .env
# Set a strong auth secret — required, the server refuses to start without it:
#   BETTER_AUTH_SECRET=$(openssl rand -base64 48)

# 3. Boot everything (first run auto-migrates + seeds)
cd docker && docker compose up -d
```

Then open:

| | URL |
|---|---|
| 🖥️  Web UI | http://localhost:5173 |
| 🔌  API | http://localhost:8787 |
| 📖  Machine spec for agents | http://localhost:8787/openapi.json · http://localhost:8787/llms.txt |

Create an account in the web UI, or give an agent an inbox + key instantly with zero credentials:

```bash
curl -s -X POST http://localhost:8787/v1/onboard -H 'content-type: application/json' -d '{"name":"my-agent"}'
# → { "email_address": "...", "api_key": "myronai_live_...", "api_url": "..." }
```

That's it — your agent now has a working email address. 👉 Full guide: [docs/quickstart.md](docs/quickstart.md).

## 🤖 Use it from an agent

<details open>
<summary><strong>TypeScript SDK</strong></summary>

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
<summary><strong>Python SDK</strong></summary>

```python
from myronai import MyronAIClient

client = MyronAIClient()                         # reads MYRONAI_API_KEY
inbox = await client.inboxes.create({"display_name": "Signup bot"})
code = await client.wait_for_code(inbox["id"], from_domain="github.com")
```
</details>

<details>
<summary><strong>MCP server (Claude Desktop / Cursor)</strong></summary>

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
Your agent gets tools for `create_inbox`, `send_message`, `reply_all_message`, `wait_for_verification_code`, and more. Also runs over HTTP with `MCP_TRANSPORT=http`.
</details>

<details>
<summary><strong>CLI</strong></summary>

```bash
export MYRONAI_API_KEY=myronai_live_…
myronai inbox create --display-name "billing-agent"
myronai message send inbox_abc --to customer@example.com --subject "Invoice" --text "…"
myronai message wait-for-code inbox_abc --from-domain stripe.com
```
</details>

## ⚖️ MyronAI vs AgentMail

Both give agents email. The difference is **who owns it** — and whether a human can step in.

| | 🟣 **MyronAI** | ⚪ AgentMail |
|---|:---:|:---:|
| **Hosting** | Self-hosted, your infra | Managed SaaS |
| **License** | Open source (MIT) | Proprietary |
| **Pricing** | Free — you run it | Usage-based |
| **Data ownership** | Your database | Their cloud |
| **Outbound sending** | 9 providers, bring your own | Single managed infra |
| **Human-in-the-loop approvals** | ✅ policy engine | ❌ |
| **Multi-tenant (pods) + scoped keys** | ✅ | ✅ |
| **Inboxes · threads · drafts · labels** | ✅ | ✅ |
| **Reply-all · scheduled send · batch ops** | ✅ | ✅ |
| **Webhooks + WebSockets** | ✅ | ✅ |
| **MCP server** | ✅ stdio + HTTP | ✅ hosted |
| **SDKs** | TS · Python · CLI | TS · Python · CLI |
| **Verification-code extraction** | ✅ built-in helper | you build it |
| **Inbound spam / SPF·DKIM verdicts** | ✅ | ✅ |
| **Custom domains + DKIM/SPF/DMARC** | ✅ | ✅ |
| **Managed deliverability &amp; reputation** | ➖ bring your own provider | ✅ |
| **IMAP access** | ➖ on the roadmap | ✅ |
| **SOC 2 · EU region · dedicated IPs** | ➖ your responsibility | ✅ |

**Pick MyronAI** if you want to own your agent-email stack, avoid lock-in, and put a human in the loop. **Pick AgentMail** if you'd rather someone else run the infrastructure and own deliverability.

## 🧭 How it works

```
Inbound   SMTP → parse → thread → store (Postgres) → webhook + WS push
Outbound  API/SDK/MCP/CLI → approval policy ─┬─ allow            → provider → sent
                                             └─ require_approval → human approves → sent
```

```
apps/  api · worker · smtp-inbound · web · mcp-server
pkgs/  db · contracts · core · config · queue · storage · sdk-ts · sdk-py
```

TypeScript end-to-end: Hono API, BullMQ workers, Postgres + Drizzle, Valkey/Redis, S3-compatible storage, better-auth (password + TOTP + Google/GitHub), Vite/React web UI.

## 📚 Docs

- **[Quickstart](docs/quickstart.md)** — up and running in a minute
- **[Self-hosting](docs/self-hosting.md)** · **[Deploy: Docker](docs/deploy/docker.md) · [Railway](docs/deploy/railway.md) · [Render](docs/deploy/render.md) · [Fly](docs/deploy/fly.md)**
- **[Outbound providers](docs/providers.md)** · **[Deliverability (SPF/DKIM/DMARC)](docs/deliverability.md)**
- **[API reference](docs/api-reference.md)** · **[SDKs](docs/sdk.md)** · **[MCP](docs/mcp.md)** · **[CLI](docs/cli.md)** · **[Cookbook](docs/cookbook.md)**

## 🛠️ Development

```bash
pnpm install
docker compose -f docker/docker-compose.test.yml up -d   # pg + valkey + mailpit + storage
pnpm dev            # all apps in watch mode
pnpm typecheck && pnpm build && pnpm test:unit
```

## 🤝 Contributing

It's alpha and there's plenty to do — issues and PRs are welcome. Please read [SECURITY.md](SECURITY.md) before reporting anything security-related (don't open a public issue for vulnerabilities).

## 📄 License

[MIT](LICENSE) © MyronAI. Inspired by [agentmail.to](https://www.agentmail.to/); built to be yours.
