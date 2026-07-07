# Quickstart

Get MyronAI running locally and put an agent through the flagship flow — onboard
an inbox, send an email, and read a verification code — with **zero external
setup**. Outbound mail uses the built-in `log` provider (prints to stdout), so
no provider account or API key is required.

> This is a local demo. For a real deployment see [self-hosting](./self-hosting.md)
> and pick an outbound [provider](./providers.md).

## 1. Boot the stack

From the repo root:

```bash
# Configure. At minimum set BETTER_AUTH_SECRET.
cp .env.example .env

# Generate a real auth secret and put it in .env:
openssl rand -base64 48
# → set BETTER_AUTH_SECRET=<that value> in .env

# Bring up postgres, valkey, object storage, api, worker, smtp, web.
cd docker && docker compose up -d
```

The `migrate` service runs migrations **and** the seed (org + user + default
domain + a sample inbox) automatically before the API starts, so the first run
is ready to use.

Open the two entry points:

```bash
open http://localhost:5173   # Web UI (approvals queue, inboxes, domains)
open http://localhost:8787   # API root
```

Sanity-check the API and its machine specs:

```bash
curl http://localhost:8787/health
curl http://localhost:8787/llms.txt        # human/agent-readable endpoint list
curl http://localhost:8787/openapi.json     # OpenAPI 3.1 spec, derived from the live route table
```

## 2. Onboard an agent

`POST /v1/onboard` is the zero-friction, **no-auth** entry point: it provisions
an agent, an inbox with a random address on the default domain, and an
agent-scoped API key — in one call.

```bash
curl -s -X POST http://localhost:8787/v1/onboard \
  -H 'content-type: application/json' \
  -d '{"name":"demo-agent"}'
```

Response:

```jsonc
{
  "agent_id": "agent_…",
  "inbox_id": "inbox_…",
  "email_address": "a1b2c3d4e5@mail.example.com",
  "api_key": "myronai_live_…",     // save this — shown once
  "api_key_id": "key_…",
  "api_url": "http://localhost:8787",
  "scopes": ["inbox:read", "messages:read", "messages:send", …],
  "message": "Onboarding complete. Save the api_key — it won't be shown again…"
}
```

Export the credentials so the SDK, CLI, and MCP server pick them up:

```bash
export MYRONAI_API_KEY=myronai_live_…
export MYRONAI_API_URL=http://localhost:8787
```

> Self-service onboarding can be disabled by setting `ONBOARDING_ENABLED=false`.
> It is rate-limited to 5 onboards per minute per IP. The onboard key includes
> `messages:send`, so this agent sends directly. To exercise the approval flow
> instead, mint an `agent`-preset key in the web UI (see the
> [cookbook](./cookbook.md)).

## 3. Send + read a verification code

Because `send` and inbound receive happen through the same instance, you can
send a message to your own inbox and read it back — a self-contained loop that
works with the `log` provider.

### Via the CLI

```bash
# From repo root, after `pnpm build` (or use `pnpm --filter myronai dev -- …`)
myronai whoami

# Send a message that contains a code to the onboarded inbox address.
myronai message send <inbox_id> \
  --to a1b2c3d4e5@mail.example.com \
  --subject "Your code" \
  --text "Your verification code is 483920"

# Poll the inbox until a 4–8 digit code lands, then print it.
myronai message wait-for-code <inbox_id> --timeout 60000
# → { "code": "483920", "message_id": "msg_…", "from": "…", "subject": "Your code" }
```

> With the `log` provider, outbound mail is printed to the worker's stdout and
> is not re-delivered back into an inbox by an external MTA. To see the full
> inbound round-trip, either point a domain's MX at the SMTP daemon on port
> `2525` (see [deliverability](./deliverability.md)) or drop a test message
> straight onto the inbound path. The `wait_for_code` helper itself is what your
> agent uses in production once real mail is arriving.

### Via the TypeScript SDK

```ts
import { MyronAIClient } from "@myronai/sdk";

const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });

// Kick off whatever triggers the email (a signup, a "resend code", etc.),
// then wait for the code to arrive:
const { code, from, subject } = await client.waitForCode(inboxId, {
  fromDomain: "github.com",   // optional filter
  timeoutMs: 120_000,
});
console.log("Got code", code, "from", from);
```

### Via MCP

Point Claude Desktop or Cursor at the MCP server (see [mcp](./mcp.md)) and ask
the agent to "sign up for X and read the verification code." It calls
`wait_for_verification_code` under the hood.

## Next steps

- [Self-hosting](./self-hosting.md) — required env, services, scaling, backups.
- [Providers](./providers.md) — switch off `log` and send real mail.
- [Cookbook](./cookbook.md) — human-in-the-loop approvals and scheduled send.
