# MCP server

The MyronAI MCP server (`@myronai/mcp-server`) exposes email tools to
MCP-compatible agents — Claude Desktop, Cursor, and anything speaking the Model
Context Protocol — so an agent can send and receive mail with no HTTP code. It's
backed by an agent-scoped API key and wraps the [TypeScript SDK](./sdk.md).

## Transport

The server runs over **stdio** — the standard MCP local transport. The host
(Claude Desktop, Cursor, etc.) launches the process and talks to it over
stdin/stdout. It reads exactly one required env var:

- `MYRONAI_API_KEY` — the agent's key (`myronai_live_…`). The server exits if
  it's missing.

The SDK inside also honors `MYRONAI_API_URL` (default `http://localhost:8787`)
for the API base URL.

### Running it

```bash
# Build once
pnpm --filter @myronai/mcp-server build

# Then the binary is on ./apps/mcp-server/dist/index.js
MYRONAI_API_KEY=myronai_live_… node apps/mcp-server/dist/index.js
```

The package also exposes a `myronai-mcp` bin.

### Exposing over HTTP

The server itself speaks stdio only. To reach it over HTTP/SSE (for a remote or
containerized agent host), front it with a generic MCP stdio↔HTTP bridge (e.g.
`mcp-proxy` / `supergateway`) that launches the stdio command and serves it on a
port. The MyronAI process is unchanged; the bridge owns the network transport.

## Tools

| Tool | What it does |
|---|---|
| `create_inbox` | Create an inbox (random address if `local_part` omitted). |
| `list_inboxes` | List inboxes accessible to this agent. |
| `send_message` | Send from an inbox. **May return `pending_approval`** per policy. |
| `reply_message` | Reply to a message (threaded; subject defaults to `Re:`). |
| `reply_all_message` | Reply to sender + all original recipients, minus own addresses. |
| `forward_message` | Forward to new recipients (original body included). |
| `list_messages` | List recent threads in an inbox. |
| `get_thread` | Full thread with agent-friendly `extracted_text`. |
| `search_messages` | Full-text search across accessible messages. |
| `delete_message` | Permanently delete a message. |
| `list_attachments` | List a message's attachments. |
| `get_attachment` | Download an attachment (returned base64). |
| `create_label` / `list_labels` | Manage inbox labels. |
| `update_thread_labels` | Add/remove labels on a thread (agent workflow state). |
| `update_draft` / `delete_draft` | Edit or delete a saved draft. |
| `wait_for_approval` | Poll a `pending_approval` draft until decided. |
| `wait_for_verification_code` | Poll an inbox and return the extracted code — the flagship signup flow. |

`send_message` returning `state: pending_approval` means the org's approval
policy held it for a human; follow up with `wait_for_approval` on the returned
draft id.

## Claude Desktop

Edit `claude_desktop_config.json`
(macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`):

```jsonc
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

Restart Claude Desktop. The MyronAI tools appear in the tool picker; ask it to
"create an inbox and sign up for X, then read the verification code."

## Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```jsonc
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

## Getting a key

Use `POST /v1/onboard` (see the [quickstart](./quickstart.md)) or mint an
`agent`-preset key in the web UI. An `agent`-preset key has **no
`messages:send`** scope, so its sends route through the approval queue — the
human-in-the-loop path. Give it a `sender`/onboard key if you want direct sends.
