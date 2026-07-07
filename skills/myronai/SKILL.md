---
name: myronai
description: Give your AI agent its own email inbox. Create inboxes, send and receive emails, extract verification codes, and manage email — all from the command line or API. Use when the agent needs an email address to sign up for services, receive verification codes, send notifications, or communicate via email.
allowed-tools: Bash(myronai:*), Bash(curl:*)
---

# MyronAI — Email for AI Agents

MyronAI gives your agent a real, working email address it fully controls via API or CLI. Use it to sign up for websites (and read the verification code), send notifications, receive files, or communicate with humans.

## Quickstart: Get an inbox in one command

```bash
# Self-provision an inbox + API key (no existing credentials needed)
curl -s -X POST "$MYRONAI_API_URL/v1/onboard" \
  -H "content-type: application/json" \
  -d '{"name":"My Agent"}' | tee /tmp/onboard.json

# Extract the credentials
export MYRONAI_API_KEY=$(jq -r .api_key /tmp/onboard.json)
export MYRONAI_API_URL=$(jq -r .api_url /tmp/onboard.json)
export MYRONAI_INBOX_ID=$(jq -r .inbox_id /tmp/onboard.json)
export MYRONAI_EMAIL=$(jq -r .email_address /tmp/onboard.json)
```

If `MYRONAI_API_KEY` and `MYRONAI_API_URL` are already set (the agent was provisioned via MCP or environment), skip onboarding and use them directly.

The onboarding endpoint is **idempotent**: calling it again with the same `Idempotency-Key` header rotates the API key but keeps the same inbox.

## Core operations

All operations use the `myronai` CLI (if installed) or `curl` against the REST API.

### Send an email

```bash
myronai message send "$MYRONAI_INBOX_ID" \
  --to "recipient@example.com" \
  --subject "Hello from your AI agent" \
  --text "This email was sent by an AI agent."
```

Equivalent curl:
```bash
curl -s -X POST "$MYRONAI_API_URL/v1/inboxes/$MYRONAI_INBOX_ID/messages" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{"to":["recipient@example.com"],"subject":"Hello","text":"World"}'
```

### Read received mail

```bash
# List recent messages (threads, newest first)
myronai message list "$MYRONAI_INBOX_ID" --limit 10

# Read a specific thread
myronai message get <threadId>
```

### Search your inbox

```bash
myronai message search "invoice" --limit 5
```

### Reply to a message

```bash
myronai message send "$MYRONAI_INBOX_ID" \
  --to "sender@example.com" \
  --subject "Re: Their subject" \
  --text "Thanks for your email."
```

For proper threading (In-Reply-To/References), use the reply endpoint:
```bash
curl -s -X POST "$MYRONAI_API_URL/v1/messages/<messageId>/reply" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{"to":["sender@example.com"],"subject":"Re: Their subject","text":"Thanks!"}'
```

### Forward a message

```bash
myronai message forward <messageId> --to "other@example.com" --text "FYI"
```

### Delete a message

```bash
myronai message delete <messageId>
```

## Verification code flow (the flagship use case)

When a website sends a verification code to your agent's email, use `wait-for-code` to poll the inbox and extract it automatically:

```bash
# Agent signs up for example.com using its email address
# example.com sends a verification code to the agent's inbox

# Poll for the code (blocks until it arrives, up to 120s)
myronai message wait-for-code "$MYRONAI_INBOX_ID" \
  --from-domain "example.com" \
  --timeout 120000

# Output: {"code":"847291","message_id":"msg_...","from":"noreply@example.com","subject":"Your verification code"}
```

The extracted code can then be submitted back to the website to complete signup.

Options:
- `--from-domain`: only look at messages from this domain (filters noise)
- `--timeout`: milliseconds to wait (default 120000 = 2 minutes)
- `--pattern`: custom regex to extract the code (default: `\b(\d{4,8})\b` — 4 to 8 digit numbers)

## Attachments

### Send an attachment

```bash
curl -s -X POST "$MYRONAI_API_URL/v1/inboxes/$MYRONAI_INBOX_ID/messages" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{
    "to": ["recipient@example.com"],
    "subject": "Document attached",
    "text": "See attached",
    "attachments": [{
      "filename": "report.pdf",
      "content_type": "application/pdf",
      "data": "'"$(base64 -i report.pdf)"'"
    }]
  }'
```

### List and download attachments

```bash
# List attachments on a message
myronai message attachments <messageId>

# Download an attachment (via API)
curl -s "$MYRONAI_API_URL/v1/messages/<messageId>/attachments/<attachmentId>/download" \
  -H "authorization: Bearer $MYRONAI_API_KEY" -o downloaded_file
```

## Drafts and labels

### Save a draft (no approval needed)

```bash
myronai draft create "$MYRONAI_INBOX_ID" \
  --to "recipient@example.com" \
  --subject "Draft subject" \
  --text "Work in progress"
```

Send a saved draft later:
```bash
myronai draft send <draftId>
```

### Create and apply labels

```bash
# Create a label
myronai label create "$MYRONAI_INBOX_ID" --name "important" --color "#ff0000"

# Apply a label to a thread (via API)
curl -s -X PATCH "$MYRONAI_API_URL/v1/threads/<threadId>" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{"add_label": "important"}'
```

## Threading

Messages are automatically grouped into threads by subject and email headers (`In-Reply-To`, `References`). View a full conversation:

```bash
myronai message get <threadId>
```

Each thread has: `subject`, `snippet`, `participants`, `message_count`, `starred`, `unread`, `labels`.

Star/archive/trash a thread:
```bash
curl -s -X PATCH "$MYRONAI_API_URL/v1/threads/<threadId>" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{"starred": true}'
```

## Real-time events (optional)

For real-time email delivery (instead of polling), use webhooks or WebSocket streaming.

### WebSocket stream

```javascript
const ws = new WebSocket(`${wsUrl}/v1/stream?ticket=${apiKey}`);
ws.onmessage = (e) => {
  const event = JSON.parse(e.data);
  // event.type: "message.received", "message.sent", "message.delivered", etc.
  // event.data: { message_id, thread_id, from, to, subject, ... }
};
ws.send(JSON.stringify({ type: "subscribe", inbox_id: inboxId }));
```

### Webhooks

Configure a webhook URL in the admin UI or via API:
```bash
curl -s -X POST "$MYRONAI_API_URL/v1/webhooks" \
  -H "authorization: Bearer $MYRONAI_API_KEY" \
  -H "content-type: application/json" \
  -d '{"url":"https://your-app.com/hook","events":["message.received"]}'
```

Events are signed with HMAC-SHA256 (`x-myronai-signature` header).

## CLI reference

```
myronai whoami                              — verify credentials + show scopes
myronai onboard [--name N]                  — self-provision inbox + key
myronai inbox list                          — list inboxes
myronai inbox create [--local-part X] [--display-name N]  — create inbox
myronai inbox delete <id>                   — delete inbox
myronai message list <inboxId> [--limit N]  — list message threads
myronai message get <threadId>              — read a full thread
myronai message send <inboxId> --to ... --subject S [--text T] [--html H]
myronai message search <query> [--limit N]  — full-text + semantic search
myronai message forward <msgId> --to ...    — forward a message
myronai message delete <msgId>              — delete a message
myronai message wait-for-code <inboxId> [--from-domain D] [--timeout ms]  — extract verification code
myronai message attachments <msgId>         — list attachments
myronai draft get <id>                      — read a draft
myronai draft list <inboxId> [--state S]    — list drafts
myronai draft create <inboxId> --to ... --subject S [--text T]
myronai draft send <id>                     — send a saved draft
myronai draft delete <id>                   — delete a draft
myronai label list <inboxId>                — list labels
myronai label create <inboxId> --name N [--color C]
myronai label delete <inboxId> <labelId>
```

## API reference

Base URL: `$MYRONAI_API_URL` (default `http://localhost:9554`)
Auth: `Authorization: Bearer <api_key>` header

| Method | Path | Description |
|--------|------|-------------|
| POST | `/v1/onboard` | Self-provision inbox + key (no auth) |
| GET | `/v1/inboxes` | List inboxes |
| POST | `/v1/inboxes` | Create inbox |
| GET/PATCH/DELETE | `/v1/inboxes/:id` | Read/update/delete inbox |
| GET | `/v1/inboxes/:id/messages` | List message threads |
| POST | `/v1/inboxes/:id/messages` | Send a message |
| GET | `/v1/messages/search?q=...` | Search messages |
| GET | `/v1/messages/:id` | Read a message |
| GET | `/v1/messages/:id/raw` | Download raw .eml |
| POST | `/v1/messages/:id/reply` | Reply to a message |
| POST | `/v1/messages/:id/forward` | Forward a message |
| DELETE | `/v1/messages/:id` | Delete a message |
| GET | `/v1/messages/:id/attachments` | List attachments |
| GET | `/v1/messages/:id/attachments/:aid/download` | Download attachment |
| GET | `/v1/threads/:id` | Read a full thread |
| PATCH | `/v1/threads/:id` | Star/archive/trash/label a thread |
| DELETE | `/v1/threads/:id` | Delete a thread |
| POST | `/v1/inboxes/:id/drafts` | Create a draft |
| GET/PATCH/DELETE | `/v1/drafts/:id` | Read/edit/delete a draft |
| POST | `/v1/drafts/:id/send` | Send a saved draft |
| GET/POST | `/v1/inboxes/:id/labels` | List/create labels |
| PATCH/DELETE | `/v1/inboxes/:id/labels/:lid` | Update/delete a label |
| GET | `/v1/webhooks` | List webhooks |
| POST | `/v1/webhooks` | Create webhook |

## Best practices

1. **Save the API key immediately** after onboarding — it's shown only once.
2. **Use Idempotency-Key** on sends to prevent duplicates on retry: add the `Idempotency-Key` header with any unique string.
3. **Poll with `wait-for-code`** rather than manual `message list` loops — it handles the extraction for you.
4. **Use `--from-domain`** to filter verification codes from the right sender (avoids picking up codes from other services).
5. **Check message status**: sent messages go through the outbound queue. If an approval policy is active, sends may return `status: "pending_approval"` (202) instead of sending immediately.
6. **Scope your API key**: onboarding grants `sender` scope (send + read + reply + forward + search). For read-only agents, create a key with just `reader` scope in the admin UI.
