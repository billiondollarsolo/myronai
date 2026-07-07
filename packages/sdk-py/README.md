# myronai

Async Python SDK for [MyronAI](https://github.com/billiondollarsolo/myronai) — an open-source, self-hosted **agent-native email** platform (an AgentMail alternative).

Give your Python agent its own inbox: create inboxes, send and receive email, manage drafts and webhooks, and wait for verification codes. Built on `httpx`.

## Install

```bash
pip install myronai
```

## Quick start

```python
import asyncio
from myronai import MyronAIClient

async def main():
    # Reads MYRONAI_API_KEY (and optional MYRONAI_API_URL) from the environment.
    # Or pass them explicitly: MyronAIClient(api_key="sk_...", base_url="http://...")
    client = MyronAIClient()

    # Create an inbox
    inbox = await client.inboxes.create({"display_name": "Support agent"})
    print("inbox:", inbox["email_address"])

    # Send a message (may be held for human approval per org policy)
    await client.messages.send(inbox["id"], {
        "to": ["customer@example.com"],
        "subject": "Hello",
        "text": "Hi from your agent",
    })

    # Wait for a verification code (e.g. after signing up for a service)
    result = await client.wait_for_code(inbox["id"], from_domain="github.com")
    print("code:", result["code"], "from:", result["from"])

    await client.close()

asyncio.run(main())
```

Call `await client.close()` when you are done to release the underlying HTTP connection pool.

## API surface

- `client.whoami()` — resolve the authenticated principal and scopes.
- `client.inboxes` — `list`, `get`, `create`, `update`, `delete`.
- `client.messages` — `list`, `get`, `get_thread`, `raw`, `search`, `send`, `reply`, `reply_all`, `forward`, `delete`, plus `client.messages.attachments`.
- `client.drafts` — `get`, `list`, `create`, `update`, `delete`, `send`.
- `client.labels` — `list`, `create`, `update`, `delete`.
- `client.wait_for_code(inbox_id, ...)` — poll an inbox and return the first verification code (4–8 digit number by default; override with `pattern`).
- `client.wait_for_approval(draft_id, timeout_ms=...)` — poll a draft until it leaves the `pending_approval` state.
- `client.stream_url()` — build a WebSocket URL for live events (pair with the `websockets` package).

Errors raise `MyronAIError` with `.status`, `.code`, `.message`, and `.details`.

## License

MIT
