#!/usr/bin/env node
import { Command } from "commander";
import { MyronAIClient } from "@myronai/sdk";

/**
 * myronai CLI — thin wrapper over the TS SDK. Useful for ops, scripting, and
 * quick demos without writing code.
 *
 * Auth: MYRONAI_API_KEY env var (or --api-key). Base URL: MYRONAI_API_URL env
 * (or --api-url), default http://localhost:8787.
 */

const program = new Command();
program
  .name("myronai")
  .description("MyronAI agent email CLI")
  .version("0.1.0")
  .option("-k, --api-key <key>", "API key (default: MYRONAI_API_KEY env)")
  .option("--api-url <url>", "API base URL (default: MYRONAI_API_URL env or http://localhost:8787)");

function client(opts: { apiKey?: string; apiUrl?: string }): MyronAIClient {
  const apiKey = opts.apiKey ?? process.env.MYRONAI_API_KEY;
  if (!apiKey) {
    console.error("Error: MYRONAI_API_KEY is required (set env var or use --api-key)");
    process.exit(1);
  }
  return new MyronAIClient({ apiKey, baseUrl: opts.apiUrl ?? process.env.MYRONAI_API_URL });
}

const out = (data: unknown) => console.log(JSON.stringify(data, null, 2));

// Shared handlers so top-level aliases and nested commands stay in sync.
async function sendHandler(inboxId: string, opts: { to?: string[]; subject?: string; text?: string; html?: string }) {
  if (!opts.to?.length || !opts.subject) {
    console.error("Error: --to and --subject are required");
    process.exit(1);
  }
  out(
    await client(program.opts()).messages.send(inboxId, {
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html: opts.html,
    }),
  );
}

async function codeHandler(inboxId: string, opts: { fromDomain?: string; timeout?: string; pattern?: string }) {
  try {
    out(await client(program.opts()).waitForCode(inboxId, {
      fromDomain: opts.fromDomain,
      timeoutMs: Number(opts.timeout),
      pattern: opts.pattern,
    }));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}

// ── whoami ─────────────────────────────────────────────────────────────────
program
  .command("whoami")
  .description("Show the authenticated principal and scopes")
  .action(async () => {
    const opts = program.opts();
    out(await client(opts).whoami());
  });

// ── inbox ──────────────────────────────────────────────────────────────────
const inbox = program.command("inbox").description("Manage inboxes");

inbox
  .command("list")
  .action(async () => out(await client(program.opts()).inboxes.list()));

inbox
  .command("create")
  .option("--local-part <part>", "local part (random if omitted)")
  .option("--display-name <name>", "display name")
  .action(async (opts) => {
    out(await client(program.opts()).inboxes.create({ local_part: opts.localPart, display_name: opts.displayName }));
  });

inbox
  .command("delete <id>")
  .action(async (id: string) => out(await client(program.opts()).inboxes.delete(id)));

// ── message ────────────────────────────────────────────────────────────────
const message = program.command("message").description("Read and send messages");

message
  .command("list <inboxId>")
  .option("--limit <n>", "max results", "50")
  .action(async (inboxId: string, opts) =>
    out(await client(program.opts()).messages.list(inboxId, { limit: Number(opts.limit) })),
  );

message
  .command("get <threadId>")
  .description("Fetch a full thread")
  .action(async (threadId: string) => out(await client(program.opts()).messages.getThread(threadId)));

message
  .command("send <inboxId>")
  .option("--to <emails...>", "recipient addresses")
  .option("--subject <subject>", "subject")
  .option("--text <body>", "plaintext body")
  .option("--html <body>", "html body")
  .action(sendHandler);

message
  .command("search <query>")
  .option("--limit <n>", "max results", "50")
  .action(async (query: string, opts) =>
    out(await client(program.opts()).messages.search(query, { limit: Number(opts.limit) })),
  );

message
  .command("forward <messageId>")
  .option("--to <emails...>", "recipient addresses")
  .option("--text <body>", "plaintext body")
  .description("Forward a message to new recipients")
  .action(async (messageId: string, opts) => {
    if (!opts.to?.length) {
      console.error("Error: --to is required");
      process.exit(1);
    }
    out(await client(program.opts()).messages.forward(messageId, { to: opts.to, text: opts.text }));
  });

message
  .command("reply <messageId>")
  .option("--to <emails...>", "override recipients (default: original sender)")
  .option("--subject <subject>", "subject (default: Re: original)")
  .option("--text <body>", "plaintext body")
  .option("--html <body>", "html body")
  .description("Reply to a message")
  .action(async (messageId: string, opts) =>
    out(
      await client(program.opts()).messages.reply(messageId, {
        ...(opts.to?.length ? { to: opts.to } : {}),
        ...(opts.subject ? { subject: opts.subject } : {}),
        text: opts.text,
        html: opts.html,
      }),
    ),
  );

message
  .command("reply-all <messageId>")
  .option("--text <body>", "plaintext body")
  .option("--html <body>", "html body")
  .description("Reply to the sender and all original recipients")
  .action(async (messageId: string, opts) =>
    out(await client(program.opts()).messages.replyAll(messageId, { text: opts.text, html: opts.html })),
  );

message
  .command("delete <messageId>")
  .description("Delete a message")
  .action(async (messageId: string) => out(await client(program.opts()).messages.delete(messageId)));

message
  .command("wait-for-code <inboxId>")
  .description("Poll an inbox for a verification code (e.g. from a website signup). Returns the code when it arrives.")
  .option("--from-domain <domain>", "only look at messages from this domain")
  .option("--timeout <ms>", "timeout in milliseconds", "120000")
  .option("--pattern <regex>", "custom regex to extract the code (default: 4-8 digit number)")
  .action(codeHandler);

// ── onboard ─────────────────────────────────────────────────────────────────
program
  .command("onboard")
  .description("Self-provision an inbox + API key (no existing credentials needed)")
  .option("--name <name>", "agent name")
  .option("--api-url <url>", "API base URL (overrides --api-url global)")
  .action(async (opts) => {
    const apiUrl = opts.apiUrl ?? program.opts().apiUrl ?? process.env.MYRONAI_API_URL ?? "http://localhost:9554";
    const res = await fetch(`${apiUrl}/v1/onboard`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: opts.name }),
    });
    const data = (await res.json()) as { error?: { message?: string }; email_address?: string; api_key?: string; api_url?: string };
    if (!res.ok) {
      console.error(`Onboarding failed: ${data?.error?.message ?? res.statusText}`);
      process.exit(1);
    }
    out(data);
    console.error(`\n✓ Inbox ready: ${data.email_address}`);
    console.error(`  Set MYRONAI_API_KEY=${data.api_key}`);
    console.error(`  Set MYRONAI_API_URL=${data.api_url}`);
  });

message
  .command("attachments <messageId>")
  .description("List attachments on a message")
  .action(async (messageId: string) => out(await client(program.opts()).messages.attachments.list(messageId)));

// ── draft ──────────────────────────────────────────────────────────────────
const draft = program.command("draft").description("Inspect and manage drafts");

draft
  .command("get <id>")
  .action(async (id: string) => out(await client(program.opts()).drafts.get(id)));

draft
  .command("list <inboxId>")
  .option("--state <state>", "draft state", "draft")
  .action(async (inboxId: string, opts) =>
    out(await client(program.opts()).drafts.list(inboxId, { state: opts.state })),
  );

draft
  .command("create <inboxId>")
  .option("--to <emails...>", "recipient addresses")
  .option("--subject <subject>", "subject")
  .option("--text <body>", "plaintext body")
  .option("--send-at <iso>", "schedule send at this ISO timestamp (future)")
  .action(async (inboxId: string, opts) => {
    out(await client(program.opts()).drafts.create(inboxId, {
      to: opts.to ?? [],
      subject: opts.subject ?? "(no subject)",
      text: opts.text,
      ...(opts.sendAt ? { send_at: opts.sendAt } : {}),
    }));
  });

draft
  .command("delete <id>")
  .action(async (id: string) => out(await client(program.opts()).drafts.delete(id)));

draft
  .command("send <id>")
  .description("Send a saved draft")
  .action(async (id: string) => out(await client(program.opts()).drafts.send(id)));

draft
  .command("wait <id>")
  .option("--timeout <ms>", "timeout in ms", "60000")
  .action(async (id: string, opts) =>
    out(await client(program.opts()).waitForApproval(id, Number(opts.timeout))),
  );

// ── label ───────────────────────────────────────────────────────────────────
const label = program.command("label").description("Manage inbox labels");

label
  .command("list <inboxId>")
  .action(async (inboxId: string) => out(await client(program.opts()).labels.list(inboxId)));

label
  .command("create <inboxId>")
  .option("--name <name>", "label name")
  .option("--color <color>", "label color (hex)")
  .action(async (inboxId: string, opts) => {
    if (!opts.name) {
      console.error("Error: --name is required");
      process.exit(1);
    }
    out(await client(program.opts()).labels.create(inboxId, { name: opts.name, color: opts.color }));
  });

label
  .command("delete <inboxId> <labelId>")
  .action(async (inboxId: string, labelId: string) =>
    out(await client(program.opts()).labels.delete(inboxId, labelId)),
  );

// ── webhook ──────────────────────────────────────────────────────────────────
const webhook = program.command("webhook").description("Manage webhooks");
webhook.command("list").action(async () => out(await client(program.opts()).webhooks.list()));
webhook
  .command("create <url>")
  .requiredOption("--events <events...>", "event types to subscribe to")
  .option("--inbox-ids <ids...>", "restrict to these inbox ids")
  .action(async (url: string, opts) =>
    out(await client(program.opts()).webhooks.create({ url, events: opts.events, inbox_ids: opts.inboxIds })),
  );
webhook.command("delete <id>").action(async (id: string) => out(await client(program.opts()).webhooks.delete(id)));
webhook.command("deliveries <id>").action(async (id: string) => out(await client(program.opts()).webhooks.deliveries(id)));

// ── domain ───────────────────────────────────────────────────────────────────
const domain = program.command("domain").description("Inspect domains");
domain.command("list").action(async () => out(await client(program.opts()).domains.list()));
domain.command("records <id>").action(async (id: string) => out(await client(program.opts()).domains.records(id)));
domain.command("zone-file <id>").action(async (id: string) => console.log(await client(program.opts()).domains.zoneFile(id)));

// (API-key management is a human-admin operation — done in the web UI, not the
// API-key-authenticated CLI.)

// ── thread ───────────────────────────────────────────────────────────────────
const thread = program.command("thread").description("Inspect threads");
thread.command("get <id>").action(async (id: string) => out(await client(program.opts()).messages.getThread(id)));

// ── top-level aliases ─────────────────────────────────────────────────────────
// Convenience shortcuts for the two most common flows. These delegate to the same
// handlers as their nested `message` counterparts, which keep working unchanged.
program
  .command("send <inboxId>")
  .description("Alias for `message send`")
  .option("--to <emails...>", "recipient addresses")
  .option("--subject <subject>", "subject")
  .option("--text <body>", "plaintext body")
  .option("--html <body>", "html body")
  .action(sendHandler);

program
  .command("code <inboxId>")
  .description("Alias for `message wait-for-code`")
  .option("--from-domain <domain>", "only look at messages from this domain")
  .option("--timeout <ms>", "timeout in milliseconds", "120000")
  .option("--pattern <regex>", "custom regex to extract the code (default: 4-8 digit number)")
  .action(codeHandler);

program.parse();
