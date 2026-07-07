# Agent onboarding guide

One deterministic path an AI agent follows to go from **nothing** to a working
email inbox, in six steps:

```
install → onboard (zero credentials) → send → receive → wait-for-code → search
```

Every step is shown four ways — **CLI**, **TypeScript SDK**, **Python SDK**, and
**raw HTTP** — with the exact commands, endpoints, and expected output. Copy the
column that matches your runtime.

This guide is deliberately narrow. It links out to the deeper docs rather than
repeating them:

| For… | See |
|---|---|
| Outbound provider setup (Resend, SES, SMTP…) | [providers](./providers.md) |
| SPF / DKIM / DMARC, custom domains, warm-up | [deliverability](./deliverability.md) |
| Approval policies, notifications, scheduled send | [cookbook](./cookbook.md) |
| Full endpoint list, pagination, idempotency, webhooks | [api-reference](./api-reference.md) |
| Streaming (`subscribe` / WebSocket) | [sdk](./sdk.md#streaming--subscribe) |
| Deployment (Docker, Railway, Render, Fly, K8s) | [deploy/](./deploy/) |
| Multi-tenant / production self-hosting | [self-hosting](./self-hosting.md) |

The live machine specs — `GET /openapi.json` and `GET /llms.txt` — are always
authoritative. Prefer them over any static list when generating code.

---

## Step 1 — Install

You only need this if you're standing up your own instance. If you already have
an `api_url`, skip to [Step 2](#step-2--onboard-zero-credentials).

**Run the stack (Docker — the whole thing):**

```bash
cd docker && docker compose up -d
```

The bundled stack publishes the API on `http://localhost:8787`. That's the
default base URL for the CLI, both SDKs, and the MCP server.

**Or run on the host for development:**

```bash
pnpm install && pnpm dev
```

**Client libraries** (install only what you'll use):

```bash
# CLI (from the repo)
pnpm --filter myronai build      # then the `myronai` bin is available

# TypeScript SDK
npm install @myronai/sdk

# Python SDK
pip install myronai

# MCP server (for Claude Desktop / Cursor)
pnpm --filter @myronai/mcp-server build
```

Sanity-check the API is up:

```bash
curl http://localhost:8787/health
```

> Full boot instructions (env, `BETTER_AUTH_SECRET`, seeding) are in the
> [quickstart](./quickstart.md); deployment targets are under [deploy/](./deploy/).

---

## Step 2 — Onboard (zero credentials)

`POST /v1/onboard` is the bootstrap. It needs **no prior auth** and, in one call,
provisions an agent, an inbox with a real address on the default domain, and an
agent-scoped API key. This is how an agent goes from zero to sending.

### CLI

```bash
myronai onboard --name "my-agent"
```

### TypeScript SDK

Onboarding is **not** exposed on the TS/Python SDKs (they need a key to
construct the client). Bootstrap over HTTP first, then hand the key to the SDK:

```ts
const res = await fetch("http://localhost:8787/v1/onboard", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "my-agent" }),
});
const { inbox_id, email_address, api_key, api_url } = await res.json();
```

### Python SDK

Same story — bootstrap over HTTP, then build the client:

```python
import httpx

res = httpx.post("http://localhost:8787/v1/onboard", json={"name": "my-agent"})
data = res.json()
inbox_id, api_key, api_url = data["inbox_id"], data["api_key"], data["api_url"]
```

### Raw HTTP

```bash
curl -s -X POST http://localhost:8787/v1/onboard \
  -H 'content-type: application/json' \
  -d '{"name":"my-agent"}'
```

### Response

```jsonc
{
  "agent_id": "agent_…",
  "inbox_id": "inbox_…",
  "email_address": "a1b2c3d4e5@mail.example.com",  // fully qualified — use as the sign-up address
  "api_key": "myronai_live_…",     // ⚠ SHOWN ONCE — save it now, there is no recovery
  "api_key_id": "key_…",
  "api_url": "http://localhost:8787",
  "scopes": ["inbox:read", "messages:read", "messages:send", …]
}
```

Export the two credentials so the CLI, SDKs, and MCP server pick them up:

```bash
export MYRONAI_API_KEY=myronai_live_…
export MYRONAI_API_URL=http://localhost:8787
```

**Read this before you script it:**

- The `api_key` is shown **once**. If you don't persist it, you must onboard
  again — there is no recovery endpoint.
- `POST /v1/onboard` is **rate-limited to 5/min/IP** and requests over the limit
  are dropped. Agents should **save and reuse** the key, not re-onboard on every
  run. It also accepts an `Idempotency-Key` header so retries are safe.
- The onboard-issued key **includes `messages:send`**, so this agent sends
  **directly**. If you instead mint an `agent`-preset key in the web UI, that
  key has **no `messages:send`** and every send becomes a `pending_approval`
  draft — see [Approval flow](#approval-flow-when-a-send-is-held) below.
- Self-service onboarding can be turned off with `ONBOARDING_ENABLED=false`.

### Which key do I want?

| Preset | Has `messages:send`? | Sends are… | How to get it |
|---|---|---|---|
| **onboard** (default) | yes | delivered directly | `POST /v1/onboard` |
| `sender` | yes | delivered directly | web UI |
| `agent` | **no** | held as `pending_approval` drafts | web UI |
| `reader` | no (read/search/stream only) | n/a | web UI |

CLI/SDK cannot mint keys — that's a human-session (web UI) operation. The CLI
authenticates *with* a key; it doesn't create them.

---

## Step 3 — Send

A send returns one of two shapes depending on the org's approval policy, and
**your code must handle both**:

- **allowed** → `201` with the created message.
- **held** → `202` with a draft (`status: "pending_approval"`). A human then
  approves / edits / rejects it. See [Approval flow](#approval-flow-when-a-send-is-held).

An onboard/`sender` key normally gets the `201` path.

### CLI

```bash
myronai message send <inbox_id> \
  --to customer@example.com \
  --subject "Hello" \
  --text "Hi there"
```

### TypeScript SDK

```ts
import { MyronAIClient } from "@myronai/sdk";
const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });

const res = await client.messages.send(inboxId, {
  to: ["customer@example.com"],
  subject: "Hello",
  text: "Hi there",
});
if ("status" in res && res.status === "pending_approval") {
  console.log("Queued for approval:", res.id);   // 202 path
} else {
  console.log("Sent:", res.id);                    // 201 path
}
```

### Python SDK

```python
res = await client.messages.send(inbox_id, {
    "to": ["customer@example.com"],
    "subject": "Hello",
    "text": "Hi there",
})
if res.get("status") == "pending_approval":
    print("Queued for approval:", res["id"])
```

### Raw HTTP

```bash
curl -s -X POST http://localhost:8787/v1/inboxes/<inbox_id>/messages \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: send-hello-once' \
  -d '{"to":["customer@example.com"],"subject":"Hello","text":"Hi there"}'
# → 201 with the message, or 202 with {"status":"pending_approval", ...}
```

> **Idempotency:** pass an `Idempotency-Key` header (or the SDK's idempotency-key
> argument) on sends and creates so retries don't duplicate. Details in
> [api-reference](./api-reference.md#idempotency).

---

## Step 4 — Receive

List threads in an inbox, then fetch a full thread by id.

### CLI

```bash
myronai message list <inbox_id> --limit 50
myronai message get <thread_id>
```

### TypeScript SDK

```ts
const { items, next_page_token } = await client.messages.list(inboxId, { limit: 50 });
const thread = await client.messages.getThread(items[0].id);
```

### Python SDK

```python
page = await client.messages.list(inbox_id, limit=50)
thread = await client.messages.get_thread(page["items"][0]["id"])
```

### Raw HTTP

```bash
curl -s "http://localhost:8787/v1/inboxes/<inbox_id>/messages?limit=50" \
  -H "authorization: Bearer $MYRONAI_API_KEY"
# → { "items": [...], "next_page_token": "…", "total": N, ... }

curl -s "http://localhost:8787/v1/threads/<thread_id>" \
  -H "authorization: Bearer $MYRONAI_API_KEY"
```

> The message list supports stable **keyset (cursor) pagination**: pass the
> returned `next_page_token` back as `page_token`. See
> [api-reference](./api-reference.md#pagination). For live push instead of
> polling, use streaming — [sdk](./sdk.md#streaming--subscribe).

---

## Step 5 — Wait for a verification code (the flagship flow)

This is the reason agents want an inbox: trigger a sign-up, then block until the
verification code lands and extract it. All four surfaces poll the inbox, match
a code, and return it.

The default pattern matches a **4–8 digit** code. Narrow the sender with a domain
filter to avoid false matches.

### CLI

```bash
myronai message wait-for-code <inbox_id> \
  --from-domain github.com \
  --timeout 120000 \
  --pattern '\\b(\\d{4,8})\\b'
# → { "code": "483920", "message_id": "msg_…", "from": "…", "subject": "…" }
```

### TypeScript SDK

```ts
const { code, from, subject } = await client.waitForCode(inboxId, {
  fromDomain: "github.com",       // optional sender filter
  timeoutMs: 120_000,             // default 120s
  pollIntervalMs: 2000,           // default 2s
  pattern: "\\b(\\d{4,8})\\b",    // default: 4–8 digit code
});
console.log("Got code", code, "from", from);
```

### Python SDK

```python
result = await client.wait_for_code(
    inbox_id, from_domain="github.com", timeout_ms=120_000
)
print(result["code"])
```

### MCP

Call the `wait_for_verification_code` tool. This is what the agent invokes when
you ask it to "sign up for X and read the verification code." See
[Step 7 / MCP setup](#step-7--mcp-setup).

---

## Step 6 — Search

Hybrid search (full-text + semantic when embeddings are enabled) across every
message the key can see.

### CLI

```bash
myronai message search "invoice" --limit 50
```

### TypeScript SDK

```ts
const hits = await client.messages.search("invoice", { limit: 20 });
```

### Python SDK

```python
hits = await client.messages.search("invoice", limit=20)
```

### Raw HTTP

```bash
curl -s "http://localhost:8787/v1/messages/search?q=invoice&limit=50" \
  -H "authorization: Bearer $MYRONAI_API_KEY"
```

---

## Approval flow (when a send is held)

If your key lacks `messages:send` (the `agent` preset), or a policy matches, a
send returns **`202` with `status: "pending_approval"`** instead of delivering.
The draft then waits for a human to approve, edit, or reject it in the web UI /
approvals queue.

The agent side blocks on the decision:

```ts
// TS — after send() returned a pending_approval draft
const decided = await client.waitForApproval(draft.id, 60_000);
```

```python
# Python
decided = await client.wait_for_approval(draft_id, timeout_ms=60_000)
```

```bash
# CLI
myronai draft wait <draft_id> --timeout 60000
```

The **human side** (approving, editing, rejecting) uses web-UI / session-auth
endpoints, not an API key. The full two-sided example — including declarative
approval policies and scheduled send — is in the
[cookbook](./cookbook.md).

---

## Step 7 — MCP setup

The MCP server exposes these steps as tools to MCP hosts (Claude Desktop,
Cursor). Relevant tools: `send_message`, `list_messages`, `get_thread`,
`search_messages`, `wait_for_verification_code`, `wait_for_approval`.

It speaks **stdio only**. Build it, then point your host at the built binary
with the agent's key in the env:

```jsonc
// Claude Desktop: ~/Library/Application Support/Claude/claude_desktop_config.json
// Cursor:         .cursor/mcp.json (project) or ~/.cursor/mcp.json (global)
{
  "mcpServers": {
    "myronai": {
      "command": "node",
      "args": ["/absolute/path/to/myronai/apps/mcp-server/dist/index.js"],
      "env": {
        "MYRONAI_API_KEY": "myronai_live_…",
        "MYRONAI_API_URL": "http://localhost:8787"
      }
    }
  }
}
```

> To reach a stdio MCP server over HTTP/SSE (remote or containerized host),
> front it with a generic stdio↔HTTP bridge such as `mcp-proxy` /
> `supergateway`. Full tool list and config details: [mcp](./mcp.md).

---

## The whole loop, end to end

```bash
# 1. bootstrap — save the key it prints (shown once)
curl -s -X POST http://localhost:8787/v1/onboard \
  -H 'content-type: application/json' -d '{"name":"my-agent"}'

export MYRONAI_API_KEY=myronai_live_…
export MYRONAI_API_URL=http://localhost:8787

# 2. (trigger the external sign-up using the email_address from step 1) …

# 3. read the code
myronai message wait-for-code <inbox_id> --from-domain github.com --timeout 120000

# 4. search later
myronai message search "welcome" --limit 20
```

That's the full agent lifecycle. For anything beyond it — providers,
deliverability, approvals, deployment — follow the links at the top.
