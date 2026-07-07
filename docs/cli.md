# CLI

The `myronai` CLI is a thin wrapper over the [TypeScript SDK](./sdk.md) — handy
for ops, scripting, and quick demos without writing code. Every command prints
JSON.

## Install & auth

The CLI lives in the `myronai` package (bin: `myronai`). Build it, then run:

```bash
pnpm --filter myronai build
# use the built bin, or `pnpm --filter myronai dev -- <args>` in dev
```

Auth comes from the environment (or flags):

- `MYRONAI_API_KEY` — the Bearer key (or `--api-key <key>`).
- `MYRONAI_API_URL` — base URL, default `http://localhost:8787` (or `--api-url <url>`).

```bash
export MYRONAI_API_KEY=myronai_live_…
export MYRONAI_API_URL=http://localhost:8787
```

Global flags apply to every command:

| Flag | Meaning |
|---|---|
| `-k, --api-key <key>` | API key (default: `MYRONAI_API_KEY`) |
| `--api-url <url>` | API base URL (default: `MYRONAI_API_URL` or `http://localhost:8787`) |

## Commands

### `whoami`

Show the authenticated principal and resolved scopes.

```bash
myronai whoami
```

### `onboard`

Self-provision an inbox + API key with **no existing credentials** (calls
`POST /v1/onboard`).

```bash
myronai onboard --name "billing-agent"
# prints the JSON, and to stderr: the email, the api_key, and the api_url to export
```

Options: `--name <name>`, `--api-url <url>`.

### `inbox`

```bash
myronai inbox list
myronai inbox create --local-part support --display-name "Support"
myronai inbox delete <id>
```

`create` options: `--local-part <part>` (random if omitted), `--display-name <name>`.

### `message`

```bash
# List threads in an inbox
myronai message list <inboxId> --limit 50

# Fetch a full thread
myronai message get <threadId>

# Send (subject to approval policy)
myronai message send <inboxId> --to a@b.com c@d.com \
  --subject "Invoice" --text "See attached." [--html "<p>…</p>"]

# Search
myronai message search "invoice" --limit 50

# Reply / reply-all / forward
myronai message reply <messageId> [--to a@b.com] [--subject "Re: …"] --text "Thanks"
myronai message reply-all <messageId> --text "Looping everyone in"
myronai message forward <messageId> --to ops@example.com --text "FYI"

# Delete
myronai message delete <messageId>

# List a message's attachments
myronai message attachments <messageId>

# Poll for a verification code (the flagship signup flow)
myronai message wait-for-code <inboxId> \
  --from-domain github.com --timeout 120000 [--pattern '\\b(\\d{4,8})\\b']
```

### `draft`

```bash
myronai draft list <inboxId> --state draft
myronai draft get <id>
myronai draft create <inboxId> --to a@b.com --subject "Hi" --text "…" \
  [--send-at 2026-01-01T00:00:00Z]     # schedule a future send
myronai draft send <id>
myronai draft delete <id>
myronai draft wait <id> --timeout 60000   # wait for a human approval decision
```

### `label`

```bash
myronai label list <inboxId>
myronai label create <inboxId> --name urgent --color "#ff0000"
myronai label delete <inboxId> <labelId>
```

### `webhook`

```bash
myronai webhook list
myronai webhook create https://example.com/hook \
  --events message.received draft.approved [--inbox-ids inbox_1 inbox_2]
myronai webhook deliveries <id>
myronai webhook delete <id>
```

### `domain`

```bash
myronai domain list
myronai domain records <id>       # DNS records to publish
myronai domain zone-file <id>     # BIND zone file (printed to stdout)
```

### `thread`

```bash
myronai thread get <id>           # full thread (alias of `message get`)
```

## Notes

- API-key management is intentionally **not** in the CLI — minting/rotating keys
  is a human-admin operation done in the web UI, since the CLI authenticates
  with an API key rather than a human session.
- `message send` may return a `pending_approval` draft rather than a sent
  message, depending on the org's approval policy — use `draft wait <id>` to
  block until a human decides. See the [cookbook](./cookbook.md).
