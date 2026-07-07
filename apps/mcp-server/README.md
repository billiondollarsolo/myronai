# @myronai/mcp-server

An [MCP](https://modelcontextprotocol.io) server that gives AI agents their own
email inbox via [MyronAI](https://github.com/billiondollarsolo/myronai) — the
self-hosted, agent-native email platform (an open-source AgentMail alternative).

Agents can create inboxes, send/receive email, reply and reply-all, search
threads, manage labels and drafts, download attachments, and — the flagship use
case — **wait for and extract a verification code** after signing up for a
service.

The server talks to your MyronAI API using an agent-scoped API key and speaks
MCP over either **stdio** (for local clients like Claude Desktop and Cursor) or
**Streamable HTTP** (for hosted/remote setups).

## Install

```bash
npm install -g @myronai/mcp-server
# or run on demand
npx @myronai/mcp-server
```

The published binary is `myronai-mcp`.

## Environment variables

| Variable            | Required | Default                 | Description                                                              |
| ------------------- | -------- | ----------------------- | ------------------------------------------------------------------------ |
| `MYRONAI_API_KEY`   | **yes**  | —                       | Agent-scoped API key for your MyronAI instance.                          |
| `MYRONAI_API_URL`   | no       | SDK default             | Base URL of your MyronAI API (set this for self-hosted deployments).     |
| `MCP_TRANSPORT`     | no       | `stdio`                 | Set to `http` to serve over Streamable HTTP instead of stdio.            |
| `MCP_HTTP_PORT`     | no       | `8788`                  | Port for the HTTP transport. Setting this also implies `MCP_TRANSPORT=http`. |

## Running over stdio (Claude Desktop / Cursor)

stdio is the default — no `MCP_TRANSPORT` needed. Add the server to your client's
MCP config.

**Claude Desktop** (`claude_desktop_config.json`) or **Cursor**
(`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "myronai": {
      "command": "npx",
      "args": ["-y", "@myronai/mcp-server"],
      "env": {
        "MYRONAI_API_KEY": "sk_your_agent_key",
        "MYRONAI_API_URL": "https://your-myronai-instance.example.com"
      }
    }
  }
}
```

If you installed it globally you can use `"command": "myronai-mcp"` with no
`args`.

## Running over Streamable HTTP

For remote/hosted setups, run the server as a long-lived HTTP process:

```bash
MYRONAI_API_KEY=sk_your_agent_key \
MCP_TRANSPORT=http \
MCP_HTTP_PORT=8788 \
myronai-mcp
```

This serves the MCP [Streamable HTTP](https://modelcontextprotocol.io/specification/basic/transports)
protocol at `http://localhost:8788/`. Clients:

- `POST /` with an `initialize` request to open a session — the response
  returns an `mcp-session-id` header.
- Send that `mcp-session-id` header on subsequent `POST` (tool calls), `GET`
  (server-to-client SSE stream), and `DELETE` (end session) requests.

Point any Streamable-HTTP-capable MCP client at the base URL:

```json
{
  "mcpServers": {
    "myronai": {
      "url": "http://localhost:8788/"
    }
  }
}
```

Put a TLS-terminating reverse proxy in front of it for anything beyond
localhost.

## Tools

| Tool                         | Description                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| `create_inbox`               | Create a new email inbox; returns its id and email address.                                   |
| `list_inboxes`               | List all inboxes accessible to this agent.                                                    |
| `send_message`               | Send an email from an inbox (may return `pending_approval` under an approval policy).         |
| `reply_message`              | Reply to a message with correct `In-Reply-To`/`References` threading.                          |
| `reply_all_message`          | Reply to the sender and all original recipients (To + Cc).                                     |
| `list_messages`              | List recent threads in an inbox, newest first.                                                 |
| `get_thread`                 | Fetch a full thread with agent-friendly `extracted_text` (reply history stripped).            |
| `search_messages`            | Full-text search across accessible messages.                                                  |
| `wait_for_approval`          | Poll a pending draft until approved/rejected/expired.                                          |
| `forward_message`            | Forward a message to new recipients (original body included).                                 |
| `delete_message`             | Delete a message permanently.                                                                  |
| `list_attachments`           | List attachments on a message.                                                                 |
| `get_attachment`             | Download an attachment's content, base64-encoded.                                             |
| `create_label`               | Create a label on an inbox.                                                                     |
| `list_labels`                | List labels on an inbox.                                                                        |
| `update_thread_labels`       | Add/remove labels on a thread.                                                                  |
| `update_draft`               | Edit a saved draft's recipients/subject/body.                                                  |
| `delete_draft`               | Delete a saved draft.                                                                           |
| `wait_for_verification_code` | Poll an inbox and auto-extract a verification code (e.g. after signing up somewhere).          |

## Development

```bash
pnpm --filter @myronai/mcp-server dev     # tsx watch, stdio
pnpm --filter @myronai/mcp-server build   # emit dist/
```

## License

MIT
