#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { MyronAIClient, MyronAIError } from "@myronai/sdk";

/**
 * MyronAI MCP server.
 *
 * Exposes inbox/message/search tools to MCP-compatible agents (Claude Desktop,
 * Cursor, etc.) so they can send/receive email with zero HTTP code. Backed by
 * an agent-scoped API key from MYRONAI_API_KEY (or MYRONAI_API_KEY).
 *
 * Tool argument schemas mirror the API's Zod contracts, so they stay in sync.
 */

const apiKey = process.env.MYRONAI_API_KEY;
if (!apiKey) {
  console.error("MYRONAI_API_KEY environment variable is required");
  process.exit(1);
}

const client = new MyronAIClient({ apiKey });

const server = new Server(
  { name: "myronai", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

// ── tool definitions ───────────────────────────────────────────────────────
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "create_inbox",
      description: "Create a new email inbox for this agent. Returns the inbox id + email address. Leave local_part blank for a random address.",
      inputSchema: {
        type: "object",
        properties: {
          local_part: { type: "string", description: "Local part before @ (e.g. 'support'). Random if omitted." },
          display_name: { type: "string" },
        },
      },
    },
    {
      name: "list_inboxes",
      description: "List all inboxes accessible to this agent.",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "send_message",
      description:
        "Send an email from an inbox. NOTE: depending on the org's approval policy, this may be held for human review (returns state=pending_approval). Provide at least one of text or html.",
      inputSchema: {
        type: "object",
        required: ["inbox_id", "to", "subject"],
        properties: {
          inbox_id: { type: "string" },
          to: { type: "array", items: { type: "string" } },
          cc: { type: "array", items: { type: "string" } },
          subject: { type: "string" },
          text: { type: "string" },
          html: { type: "string" },
        },
      },
    },
    {
      name: "reply_message",
      description: "Reply to a specific message. Sets In-Reply-To/References for correct threading. Subject defaults to 'Re: <original>'.",
      inputSchema: {
        type: "object",
        required: ["message_id", "text"],
        properties: {
          message_id: { type: "string", description: "The MyronAI message id to reply to." },
          to: { type: "array", items: { type: "string" }, description: "Defaults to the original sender." },
          subject: { type: "string", description: "Defaults to 'Re: <original subject>'." },
          text: { type: "string" },
        },
      },
    },
    {
      name: "reply_all_message",
      description: "Reply to the sender AND all original recipients (To + Cc), excluding this inbox's own addresses. Subject defaults to 'Re: <original>'.",
      inputSchema: {
        type: "object",
        required: ["message_id", "text"],
        properties: {
          message_id: { type: "string", description: "The MyronAI message id to reply-all to." },
          text: { type: "string" },
          html: { type: "string" },
        },
      },
    },
    {
      name: "list_messages",
      description: "List recent message threads in an inbox, newest first.",
      inputSchema: {
        type: "object",
        required: ["inbox_id"],
        properties: {
          inbox_id: { type: "string" },
          limit: { type: "number", default: 50 },
        },
      },
    },
    {
      name: "get_thread",
      description: "Fetch a full thread (all messages) including the agent-friendly extracted_text with reply history stripped.",
      inputSchema: {
        type: "object",
        required: ["thread_id"],
        properties: { thread_id: { type: "string" } },
      },
    },
    {
      name: "search_messages",
      description: "Full-text search across messages the agent can access.",
      inputSchema: {
        type: "object",
        required: ["query"],
        properties: {
          query: { type: "string" },
          limit: { type: "number", default: 50 },
        },
      },
    },
    {
      name: "wait_for_approval",
      description: "Poll a pending draft until it's approved/rejected/expired. Use after send_message returns pending_approval.",
      inputSchema: {
        type: "object",
        required: ["draft_id"],
        properties: {
          draft_id: { type: "string" },
          timeout_ms: { type: "number", default: 60000 },
        },
      },
    },
    {
      name: "forward_message",
      description: "Forward a message to new recipients. Includes the original message body.",
      inputSchema: {
        type: "object",
        required: ["message_id", "to"],
        properties: {
          message_id: { type: "string" },
          to: { type: "array", items: { type: "string" } },
          text: { type: "string", description: "Optional cover note; original body is included automatically." },
        },
      },
    },
    {
      name: "delete_message",
      description: "Delete a message permanently.",
      inputSchema: {
        type: "object",
        required: ["message_id"],
        properties: { message_id: { type: "string" } },
      },
    },
    {
      name: "list_attachments",
      description: "List attachments on a message.",
      inputSchema: {
        type: "object",
        required: ["message_id"],
        properties: { message_id: { type: "string" } },
      },
    },
    {
      name: "create_label",
      description: "Create a label on an inbox for categorizing threads.",
      inputSchema: {
        type: "object",
        required: ["inbox_id", "name"],
        properties: {
          inbox_id: { type: "string" },
          name: { type: "string" },
          color: { type: "string", description: "Hex color, e.g. #ff0000" },
        },
      },
    },
    {
      name: "list_labels",
      description: "List labels on an inbox.",
      inputSchema: {
        type: "object",
        required: ["inbox_id"],
        properties: { inbox_id: { type: "string" } },
      },
    },
    {
      name: "update_thread_labels",
      description: "Add or remove labels on a thread (agent workflow state).",
      inputSchema: {
        type: "object",
        required: ["thread_id"],
        properties: {
          thread_id: { type: "string" },
          add_labels: { type: "array", items: { type: "string" } },
          remove_labels: { type: "array", items: { type: "string" } },
        },
      },
    },
    {
      name: "update_draft",
      description: "Edit a saved draft's recipients/subject/body.",
      inputSchema: {
        type: "object",
        required: ["draft_id"],
        properties: {
          draft_id: { type: "string" },
          to: { type: "array", items: { type: "string" } },
          subject: { type: "string" },
          text: { type: "string" },
          html: { type: "string" },
        },
      },
    },
    {
      name: "delete_draft",
      description: "Delete a saved draft.",
      inputSchema: { type: "object", required: ["draft_id"], properties: { draft_id: { type: "string" } } },
    },
    {
      name: "get_attachment",
      description: "Download an attachment's content, returned base64-encoded.",
      inputSchema: {
        type: "object",
        required: ["message_id", "attachment_id"],
        properties: { message_id: { type: "string" }, attachment_id: { type: "string" } },
      },
    },
    {
      name: "wait_for_verification_code",
      description: "Poll an inbox for a verification code from an email (e.g. after signing up for a website). Extracts and returns the code automatically. This is the flagship use case: agent signs up somewhere, the site emails a code, the agent reads it here.",
      inputSchema: {
        type: "object",
        required: ["inbox_id"],
        properties: {
          inbox_id: { type: "string", description: "The inbox to poll for the code." },
          from_domain: { type: "string", description: "Only look at messages from this domain (e.g. 'github.com')." },
          timeout_ms: { type: "number", default: 120000, description: "How long to wait in milliseconds." },
        },
      },
    },
  ],
}));

// ── tool dispatch ──────────────────────────────────────────────────────────
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params;

  try {
    let result: unknown;
    switch (name) {
      case "create_inbox":
        result = await client.inboxes.create({
          local_part: (args as { local_part?: string }).local_part,
          display_name: (args as { display_name?: string }).display_name,
        });
        break;

      case "list_inboxes":
        result = await client.inboxes.list();
        break;

      case "send_message": {
        const a = args as { inbox_id: string; to: string[]; cc?: string[]; subject: string; text?: string; html?: string };
        result = await client.messages.send(a.inbox_id, {
          to: a.to,
          cc: a.cc,
          subject: a.subject,
          text: a.text,
          html: a.html,
        });
        break;
      }

      case "reply_message": {
        const a = args as { message_id: string; to?: string[]; subject?: string; text: string };
        result = await client.messages.reply(a.message_id, {
          ...(a.to?.length ? { to: a.to } : {}),
          ...(a.subject ? { subject: a.subject } : {}),
          text: a.text,
        });
        break;
      }

      case "reply_all_message": {
        const a = args as { message_id: string; text: string; html?: string };
        result = await client.messages.replyAll(a.message_id, { text: a.text, html: a.html });
        break;
      }

      case "list_messages": {
        const a = args as { inbox_id: string; limit?: number };
        result = await client.messages.list(a.inbox_id, { limit: a.limit });
        break;
      }

      case "get_thread": {
        const a = args as { thread_id: string };
        result = await client.messages.getThread(a.thread_id);
        break;
      }

      case "search_messages": {
        const a = args as { query: string; limit?: number };
        result = await client.messages.search(a.query, { limit: a.limit });
        break;
      }

      case "wait_for_approval": {
        const a = args as { draft_id: string; timeout_ms?: number };
        result = await client.waitForApproval(a.draft_id, a.timeout_ms);
        break;
      }

      case "forward_message": {
        const a = args as { message_id: string; to: string[]; text?: string };
        result = await client.messages.forward(a.message_id, { to: a.to, text: a.text });
        break;
      }

      case "delete_message": {
        const a = args as { message_id: string };
        result = await client.messages.delete(a.message_id);
        break;
      }

      case "list_attachments": {
        const a = args as { message_id: string };
        result = await client.messages.attachments.list(a.message_id);
        break;
      }

      case "create_label": {
        const a = args as { inbox_id: string; name: string; color?: string };
        result = await client.labels.create(a.inbox_id, { name: a.name, color: a.color });
        break;
      }

      case "list_labels": {
        const a = args as { inbox_id: string };
        result = await client.labels.list(a.inbox_id);
        break;
      }

      case "update_thread_labels": {
        const a = args as { thread_id: string; add_labels?: string[]; remove_labels?: string[] };
        result = await client.threads.batchUpdate([a.thread_id], { add_labels: a.add_labels, remove_labels: a.remove_labels });
        break;
      }

      case "update_draft": {
        const a = args as { draft_id: string; to?: string[]; subject?: string; text?: string; html?: string };
        const { draft_id, ...body } = a;
        result = await client.drafts.update(draft_id, body);
        break;
      }

      case "delete_draft": {
        const a = args as { draft_id: string };
        result = await client.drafts.delete(a.draft_id);
        break;
      }

      case "get_attachment": {
        const a = args as { message_id: string; attachment_id: string };
        const res = await client.messages.attachments.download(a.message_id, a.attachment_id);
        const buf = Buffer.from(await res.arrayBuffer());
        result = {
          message_id: a.message_id,
          attachment_id: a.attachment_id,
          content_type: res.headers.get("content-type"),
          size: buf.length,
          base64: buf.toString("base64"),
        };
        break;
      }

      case "wait_for_verification_code": {
        const a = args as { inbox_id: string; from_domain?: string; timeout_ms?: number };
        result = await client.waitForCode(a.inbox_id, {
          fromDomain: a.from_domain,
          timeoutMs: a.timeout_ms,
        });
        break;
      }

      default:
        return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    }

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (err) {
    const text =
      err instanceof MyronAIError
        ? `MyronAI API error ${err.status} (${err.code}): ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { content: [{ type: "text", text }], isError: true };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("MyronAI MCP server running on stdio");
