# @myronai/sdk

Typed, dependency-free TypeScript SDK for [MyronAI](https://github.com/billiondollarsolo/myronai) — an open-source, self-hosted **agent-native email** platform (an AgentMail alternative).

Give your agent its own inbox: create inboxes, send and receive email, manage drafts and webhooks, stream live events, and wait for verification codes.

## Install

```bash
npm i @myronai/sdk
# or: pnpm add @myronai/sdk   /   yarn add @myronai/sdk
```

Runs anywhere with a global `fetch` (Node 18+, Bun, Deno, browsers). Zero runtime dependencies.

## Quick start

```ts
import { MyronAIClient } from "@myronai/sdk";

const client = new MyronAIClient({
  apiKey: process.env.MYRONAI_API_KEY!,
  // baseUrl defaults to MYRONAI_API_URL env or http://localhost:8787
});

// Create an inbox
const inbox = await client.inboxes.create({ display_name: "Support agent" });
console.log(inbox.email_address);

// Send a message (may be held for approval per org policy)
await client.messages.send(inbox.id, {
  to: ["customer@example.com"],
  subject: "Hello",
  text: "Hi from your agent",
});

// Wait for a verification code to land (e.g. after signing up for a service)
const { code, from, subject } = await client.waitForCode(inbox.id, {
  fromDomain: "github.com",
  timeoutMs: 120_000,
});
console.log(`Got code ${code} from ${from} (${subject})`);
```

## Client options

```ts
new MyronAIClient({
  apiKey: string,        // required — Bearer API key
  baseUrl?: string,      // default: MYRONAI_API_URL env or http://localhost:8787
  fetch?: typeof fetch,  // inject a custom fetch implementation
});
```

Errors are thrown as `MyronAIError` with `status`, `code`, `message`, and optional `details`.

## API surface

- `client.whoami()` — resolve the authenticated principal and scopes.
- `client.inboxes` — `list`, `get`, `create`, `update`, `delete`.
- `client.messages` — `list`, `get`, `getThread`, `raw`, `search`, `send`, `reply`, `replyAll`, `forward`, `delete`, `attachments`.
- `client.drafts` — `get`, `list`, `create`, `update`, `delete`, `send`.
- `client.threads` — `batchGet`, `batchUpdate`.
- `client.labels` — `list`, `create`, `update`, `delete`.
- `client.webhooks` — `list`, `create`, `delete`, `deliveries`.
- `client.domains` — `list`, `records`, `zoneFile`.
- `client.waitForCode(inboxId, opts?)` — poll an inbox and return the first verification code (4–8 digits by default; override with `pattern`).
- `client.waitForApproval(draftId, timeoutMs?)` — poll a draft until it leaves the `pending_approval` state.
- `client.stream()` — open a raw `WebSocket` for live events. `client.subscribe({ onEvent })` layers on typed events and auto-reconnect.

Mutating calls accept an optional trailing `idempotencyKey` string so retries are safe.

## License

MIT
