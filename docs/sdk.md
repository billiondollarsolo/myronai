# SDKs

MyronAI ships typed clients for TypeScript (`@myronai/sdk`) and Python
(`myronai`). Both are thin, dependency-light wrappers over the [REST
API](./api-reference.md): Bearer auth, idempotency keys, typed responses, plus
agent-focused helpers like `waitForCode` and live `subscribe`.

Both read credentials from the environment by default:

- `MYRONAI_API_KEY` — the Bearer key (`myronai_live_…`).
- `MYRONAI_API_URL` — base URL, default `http://localhost:8787`.

## TypeScript — `@myronai/sdk`

```ts
import { MyronAIClient } from "@myronai/sdk";

const client = new MyronAIClient({
  apiKey: process.env.MYRONAI_API_KEY!,
  // baseUrl defaults to MYRONAI_API_URL or http://localhost:8787
});
```

### Inboxes & messages

```ts
const inbox = await client.inboxes.create({ display_name: "Support agent" });

// Send — may return a message OR a pending_approval draft depending on policy.
const res = await client.messages.send(inbox.id, {
  to: ["customer@example.com"],
  subject: "Hello",
  text: "Hi there",
});
if ("status" in res && res.status === "pending_approval") {
  console.log("Queued for approval:", res.id);
}

// List threads (filters + keyset paging)
const { items, next_page_token } = await client.messages.list(inbox.id, {
  folder: "inbox",
  limit: 50,
  sender: "github.com",
});

// Full thread, single message, raw EML
const thread = await client.messages.getThread(items[0].id);
const msg = await client.messages.get("msg_…");
const rawResponse = await client.messages.raw("msg_…"); // Fetch Response (message/rfc822)

// Reply / reply-all / forward
await client.messages.reply("msg_…", { text: "Thanks!" });
await client.messages.replyAll("msg_…", { text: "Looping everyone in." });
await client.messages.forward("msg_…", { to: ["ops@example.com"] });

// Hybrid search (FTS + semantic when OPENAI_API_KEY is set)
const hits = await client.messages.search("invoice", { limit: 20 });
```

### `waitForCode` — the flagship helper

Poll an inbox until a verification code arrives, extract it, and return it:

```ts
const { code, from, subject } = await client.waitForCode(inbox.id, {
  fromDomain: "github.com",   // optional: only match this sender domain
  timeoutMs: 120_000,         // default 120s
  pollIntervalMs: 2000,       // default 2s
  pattern: "\\b(\\d{4,8})\\b", // default: 4–8 digit code
});
```

### Drafts & scheduled send

```ts
// Save a draft
const draft = await client.drafts.create(inbox.id, {
  to: ["a@b.com"],
  subject: "Draft",
  text: "…",
});

// Scheduled send: create with a future send_at
await client.drafts.create(inbox.id, {
  to: ["a@b.com"],
  subject: "Reminder",
  text: "…",
  send_at: new Date(Date.now() + 3600_000).toISOString(),
});

await client.drafts.update(draft.id, { subject: "Updated" });
await client.drafts.send(draft.id);          // send a saved draft now
await client.drafts.get(draft.id);

// When a send is policy-gated, wait for a human decision:
const decided = await client.waitForApproval(draft.id, 60_000);
```

### Lists, labels, threads, metrics, webhooks, domains

```ts
// Directional allow/block lists: (send|receive|reply) × (allow|block)
await client.lists.add("send", "block", "spam@evil.com", { reason: "phishing" });
await client.lists.list("send", "block");

// Labels
await client.labels.create(inbox.id, { name: "urgent", color: "#ff0000" });

// Batch thread ops
await client.threads.batchUpdate(["thr_1", "thr_2"], { add_labels: ["done"] });

// Metrics
await client.metrics.usage(["message_count", "storage_bytes"]);
await client.metrics.events({ event_types: ["message.received"], period: 3600 });

// Webhooks & domains
await client.webhooks.create({ url: "https://…/hook", events: ["message.received"] });
await client.domains.records("dom_…");
```

### Streaming — `subscribe`

`subscribe` opens a WebSocket with typed events and **automatic reconnection**
(exponential backoff). It returns an unsubscribe function.

```ts
const stop = client.subscribe({
  inboxId: inbox.id,
  eventTypes: ["message.received", "draft.approved"],
  onEvent: (e) => console.log(e.type, e.data),
  onError: (err) => console.error(err),
});

// later…
stop();
```

For a raw socket, `client.stream()` returns a `WebSocket` you manage yourself.

## Python — `myronai`

Async client built on `httpx` (+ `websockets` for streaming).

```python
import os
from myronai import MyronAIClient

client = MyronAIClient(api_key=os.environ["MYRONAI_API_KEY"])
# base_url defaults to MYRONAI_API_URL or http://localhost:8787

async def main():
    inbox = await client.inboxes.create({"display_name": "agent"})

    # Send (may return a pending_approval draft)
    await client.messages.send(inbox["id"], {
        "to": ["customer@example.com"],
        "subject": "Hello",
        "text": "Hi there",
    })

    # Read a verification code
    result = await client.wait_for_code(
        inbox["id"], from_domain="github.com", timeout_ms=120_000
    )
    print(result["code"])

    await client.close()
```

Resources mirror the TS SDK:

```python
await client.inboxes.list()
await client.messages.list(inbox_id, limit=50)
await client.messages.get_thread(thread_id)
await client.messages.reply(message_id, {"text": "thanks"})
await client.messages.reply_all(message_id, {"text": "…"})
await client.messages.forward(message_id, {"to": ["ops@example.com"]})
await client.messages.search("invoice", limit=20)

# Drafts (incl. scheduled send via send_at) + approval polling
await client.drafts.create(inbox_id, {"to": ["a@b.com"], "subject": "s", "text": "…",
                                      "send_at": "2026-01-01T00:00:00Z"})
await client.drafts.send(draft_id)
await client.wait_for_approval(draft_id, timeout_ms=60_000)

# Labels + attachments
await client.labels.create(inbox_id, {"name": "urgent"})
data = await client.messages.attachments.download(message_id, attachment_id)  # bytes
```

### Streaming (Python)

The client gives you the WebSocket URL (API key passed as the `ticket`); use it
with the `websockets` library:

```python
import json, websockets

url = client.stream_url()
async with websockets.connect(url) as ws:
    await ws.send(json.dumps({"type": "subscribe", "inbox_id": inbox_id}))
    async for raw in ws:
        print(json.loads(raw))
```

## Idempotency

Both SDKs take an idempotency key on creating/sending calls so retries don't
duplicate:

```ts
await client.inboxes.create({ display_name: "x" }, "create-x-once");
await client.messages.send(inbox.id, body, "send-abc-once");
```

```python
await client.inboxes.create({"display_name": "x"}, idempotency_key="create-x-once")
await client.messages.send(inbox_id, body, idempotency_key="send-abc-once")
```
