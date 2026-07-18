import type { Inbox, Message, Thread, Draft, CreateInbox, PatchInbox, SendMessage, ForwardMessage } from "@myronai/contracts";

/**
 * MyronAI TypeScript SDK.
 *
 * Minimal, dependency-free typed client. Auth is a Bearer API key. Handles
 * idempotency keys, JSON parsing, and typed responses. Designed to be embedded
 * directly in agents or wrapped by the MCP server.
 *
 * Usage:
 *   const client = new MyronAIClient({ apiKey: process.env.MYRONAI_API_KEY! });
 *   const inbox = await client.inboxes.create({});
 *   await client.messages.send(inbox.id, { to: ["x@y.com"], subject: "hi", text: "hello" });
 *   const ws = client.stream(inbox.id); // live events
 */

export interface MyronAIClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class MyronAIError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

const CODE_KEYWORDS = /\b(code|verification|otp|passcode|pin|one[- ]?time)\b/i;

/** Strip HTML tags for code extraction (keep text content). */
function stripHtml(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

/**
 * Extract a verification code from subject/body. Prefers keyword-adjacent
 * matches over the first digit run (so "© 2026 … code: 48291" returns 48291).
 * When `requireDigit` is true (default alphanumeric pattern), pure letter tokens are skipped.
 * Exported for unit tests.
 */
export function extractVerificationCode(
  subject: string,
  textBody: string | null | undefined,
  htmlBody: string | null | undefined,
  codeRegex: RegExp,
  requireDigit = true,
): string | null {
  const textFirst = `${subject} ${textBody ?? ""}`.trim();
  const htmlFallback = htmlBody ? stripHtml(htmlBody) : "";
  // Prefer plain text; fall back to stripped HTML when text has no match.
  for (const haystack of [textFirst, htmlFallback].filter((h) => h.length > 0)) {
    const re = new RegExp(codeRegex.source, codeRegex.flags.includes("g") ? codeRegex.flags : codeRegex.flags + "g");
    const candidates: { code: string; index: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(haystack)) !== null) {
      const code = m[1] ?? m[0];
      if (requireDigit && !/\d/.test(code)) continue;
      candidates.push({ code, index: m.index });
    }
    if (candidates.length === 0) continue;
    // Prefer candidate nearest a verification keyword.
    let best = candidates[0]!;
    let bestDist = Infinity;
    for (const c of candidates) {
      const windowStart = Math.max(0, c.index - 40);
      const window = haystack.slice(windowStart, c.index + c.code.length + 10);
      if (CODE_KEYWORDS.test(window)) {
        const kw = window.search(CODE_KEYWORDS);
        const dist = Math.abs(c.index - windowStart - kw);
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
    }
    if (bestDist < Infinity) return best.code;
    return candidates[0]!.code;
  }
  return null;
}

export class MyronAIClient {
  private apiKey: string;
  private baseUrl: string;
  private fetchFn: typeof fetch;

  constructor(opts: MyronAIClientOptions) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? process.env.MYRONAI_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
    this.fetchFn = opts.fetch ?? fetch;
  }

  private async req<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> {
    const { idempotencyKey, headers, ...rest } = init;
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...rest,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        ...headers,
      },
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = json?.error ?? { code: "unknown", message: res.statusText };
      throw new MyronAIError(res.status, err.code, err.message, err.details);
    }
    return json as T;
  }

  /** Verify the API key and see the resolved principal/scopes. */
  whoami() {
    return this.req<{ type: string; id: string; org_id: string; scopes: string[]; agent_id: string | null }>(
      "/v1/whoami",
    );
  }

  inboxes = {
    list: () => this.req<{ items: Inbox[]; total: number }>("/v1/inboxes"),
    get: (id: string) => this.req<Inbox>(`/v1/inboxes/${id}`),
    create: (body: CreateInbox = {}, idempotencyKey?: string) =>
      this.req<Inbox>("/v1/inboxes", {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      }),
    update: (id: string, body: PatchInbox) =>
      this.req<Inbox>(`/v1/inboxes/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    delete: (id: string) => this.req<{ deleted: boolean }>(`/v1/inboxes/${id}`, { method: "DELETE" }),
  };

  messages = {
    list: (
      inboxId: string,
      opts: {
        limit?: number;
        offset?: number;
        folder?: string;
        sender?: string;
        recipient?: string;
        subject?: string;
        before?: string;
        after?: string;
        ascending?: boolean;
        include_spam?: boolean;
        include_blocked?: boolean;
        include_unauthenticated?: boolean;
        page_token?: string;
      } = {},
    ) => {
      const qs = new URLSearchParams({ limit: String(opts.limit ?? 50), offset: String(opts.offset ?? 0) });
      for (const k of ["folder", "sender", "recipient", "subject", "before", "after", "page_token"] as const) {
        if (opts[k]) qs.set(k, String(opts[k]));
      }
      if (opts.ascending) qs.set("ascending", "true");
      for (const k of ["include_spam", "include_blocked", "include_unauthenticated"] as const) {
        if (opts[k]) qs.set(k, "true");
      }
      return this.req<{ items: Thread[]; total: number; next_page_token: string | null }>(`/v1/inboxes/${inboxId}/messages?${qs}`);
    },
    get: (id: string) => this.req<Message>(`/v1/messages/${id}`),
    getThread: (threadId: string) => this.req<Thread & { messages: Message[] }>(`/v1/threads/${threadId}`),
    raw: (id: string) =>
      this.fetchFn(`${this.baseUrl}/v1/messages/${id}/raw`, {
        headers: { authorization: `Bearer ${this.apiKey}` },
      }),
    search: (q: string, opts: { inboxId?: string; limit?: number } = {}) =>
      this.req<{ items: Message[] }>(
        `/v1/messages/search?${new URLSearchParams({
          q,
          ...(opts.inboxId ? { inbox_id: opts.inboxId } : {}),
          limit: String(opts.limit ?? 50),
        })}`,
      ),
    send: (inboxId: string, body: SendMessage, idempotencyKey?: string) =>
      this.req<Message | (Draft & { status: string; message: string })>(`/v1/inboxes/${inboxId}/messages`, {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      }),
    reply: (messageId: string, body: Partial<SendMessage> = {}, idempotencyKey?: string) =>
      this.req<Message | (Draft & { status: string; message: string })>(`/v1/messages/${messageId}/reply`, {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      }),
    replyAll: (messageId: string, body: Partial<SendMessage> = {}, idempotencyKey?: string) =>
      this.req<Message | (Draft & { status: string; message: string })>(`/v1/messages/${messageId}/reply-all`, {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      }),
    forward: (messageId: string, body: ForwardMessage, idempotencyKey?: string) =>
      this.req<Message | (Draft & { status: string; message: string })>(`/v1/messages/${messageId}/forward`, {
        method: "POST",
        body: JSON.stringify(body),
        idempotencyKey,
      }),
    delete: (id: string) =>
      this.req<{ deleted: boolean }>(`/v1/messages/${id}`, { method: "DELETE" }),
    attachments: {
      list: (messageId: string) =>
        this.req<{ items: unknown[]; total: number }>(`/v1/messages/${messageId}/attachments`),
      download: (messageId: string, attachmentId: string) =>
        this.fetchFn(`${this.baseUrl}/v1/messages/${messageId}/attachments/${attachmentId}/download`, {
          headers: { authorization: `Bearer ${this.apiKey}` },
        }),
    },
  };

  webhooks = {
    list: () => this.req<{ items: unknown[]; total: number }>("/v1/webhooks"),
    create: (body: { url: string; events: string[]; inbox_ids?: string[] }) =>
      this.req<{ id: string; secret: string }>("/v1/webhooks", { method: "POST", body: JSON.stringify(body) }),
    delete: (id: string) => this.req<{ deleted: boolean }>(`/v1/webhooks/${id}`, { method: "DELETE" }),
    deliveries: (id: string) => this.req<{ items: unknown[] }>(`/v1/webhooks/${id}/deliveries`),
  };

  domains = {
    list: () => this.req<{ items: unknown[]; total: number } | unknown[]>("/v1/admin/domains"),
    records: (id: string) => this.req<unknown>(`/v1/admin/domains/${id}/records`),
    zoneFile: (id: string) =>
      this.fetchFn(`${this.baseUrl}/v1/admin/domains/${id}/zone-file`, { headers: { authorization: `Bearer ${this.apiKey}` } }).then((r) => r.text()),
  };

  /** Time-bucketed event counts + point-in-time usage counters. */
  metrics = {
    events: (opts: { event_types?: string[]; start?: string; end?: string; period?: number } = {}) => {
      const qs = new URLSearchParams();
      if (opts.event_types?.length) qs.set("event_types", opts.event_types.join(","));
      if (opts.start) qs.set("start", opts.start);
      if (opts.end) qs.set("end", opts.end);
      if (opts.period) qs.set("period", String(opts.period));
      return this.req<{ period: number; buckets: unknown[] }>(`/v1/metrics/events?${qs}`);
    },
    usage: (types?: string[]) =>
      this.req<{ usage: Record<string, number> }>(`/v1/metrics/usage${types ? `?types=${types.join(",")}` : ""}`),
  };

  /** Directional allow/block lists (send | receive | reply) × (allow | block). */
  lists = {
    list: (direction: "send" | "receive" | "reply", type: "allow" | "block", inboxId?: string) =>
      this.req<{ items: unknown[]; total: number }>(
        inboxId ? `/v1/inboxes/${inboxId}/lists/${direction}/${type}` : `/v1/lists/${direction}/${type}`,
      ),
    add: (direction: "send" | "receive" | "reply", type: "allow" | "block", entry: string, opts: { inboxId?: string; reason?: string } = {}) =>
      this.req<unknown>(
        opts.inboxId ? `/v1/inboxes/${opts.inboxId}/lists/${direction}/${type}` : `/v1/lists/${direction}/${type}`,
        { method: "POST", body: JSON.stringify({ entry, reason: opts.reason }) },
      ),
    remove: (direction: "send" | "receive" | "reply", type: "allow" | "block", id: string, inboxId?: string) =>
      this.req<{ deleted: boolean }>(
        inboxId ? `/v1/inboxes/${inboxId}/lists/${direction}/${type}/${id}` : `/v1/lists/${direction}/${type}/${id}`,
        { method: "DELETE" },
      ),
  };

  threads = {
    batchGet: (ids: string[]) =>
      this.req<{ items: Thread[]; total: number }>(`/v1/threads/batch-get`, {
        method: "POST",
        body: JSON.stringify({ ids }),
      }),
    batchUpdate: (
      ids: string[],
      update: {
        starred?: boolean;
        archived?: boolean;
        trashed?: boolean;
        unread?: boolean;
        add_labels?: string[];
        remove_labels?: string[];
        set_labels?: string[];
      },
    ) =>
      this.req<{ updated: string[]; count: number }>(`/v1/threads/batch-update`, {
        method: "POST",
        body: JSON.stringify({ ids, ...update }),
      }),
  };

  labels = {
    list: (inboxId: string) =>
      this.req<{ items: unknown[]; total: number }>(`/v1/inboxes/${inboxId}/labels`),
    create: (inboxId: string, body: { name: string; color?: string }) =>
      this.req<unknown>(`/v1/inboxes/${inboxId}/labels`, { method: "POST", body: JSON.stringify(body) }),
    update: (inboxId: string, labelId: string, body: { name?: string; color?: string }) =>
      this.req<unknown>(`/v1/inboxes/${inboxId}/labels/${labelId}`, { method: "PATCH", body: JSON.stringify(body) }),
    delete: (inboxId: string, labelId: string) =>
      this.req<{ deleted: boolean }>(`/v1/inboxes/${inboxId}/labels/${labelId}`, { method: "DELETE" }),
  };

  drafts = {
    get: (id: string) => this.req<Draft>(`/v1/drafts/${id}`),
    list: (inboxId: string, opts: { state?: string } = {}) =>
      this.req<{ items: Draft[]; total: number }>(
        `/v1/inboxes/${inboxId}/drafts?${new URLSearchParams({ state: opts.state ?? "draft" })}`,
      ),
    create: (inboxId: string, body: { to: string[]; subject: string; text?: string; html?: string; cc?: string[]; bcc?: string[]; send_at?: string }) =>
      this.req<Draft>(`/v1/inboxes/${inboxId}/drafts`, { method: "POST", body: JSON.stringify(body) }),
    update: (id: string, body: Record<string, unknown>) =>
      this.req<Draft>(`/v1/drafts/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    delete: (id: string) =>
      this.req<{ deleted: boolean }>(`/v1/drafts/${id}`, { method: "DELETE" }),
    send: (id: string) =>
      this.req<Message>(`/v1/drafts/${id}/send`, { method: "POST" }),
  };

  /** Poll a draft until it transitions out of pending_approval (or timeout). */
  async waitForApproval(draftId: string, timeoutMs = 60_000): Promise<Draft> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const draft = await this.drafts.get(draftId);
      if (draft.state !== "pending_approval") return draft;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new MyronAIError(408, "timeout", `Draft ${draftId} still pending after ${timeoutMs}ms`);
  }

  /**
   * Wait for a verification code to arrive in an inbox. Polls the inbox for new
   * messages, extracts a keyword-adjacent alphanumeric/digit code, and returns it.
   * The flagship use case: agent signs up for a website, the site emails a code,
   * the agent reads it here and completes signup.
   *
   * @param inboxId The inbox to poll.
   * @param opts.fromDomain Only look at messages from this domain (e.g. "github.com").
   * @param opts.timeoutMs How long to wait before giving up (default 120s).
   * @param opts.pollIntervalMs How often to check (default 2s).
   * @param opts.pattern Custom regex (default: \b([A-Z0-9]{4,8})\b with digit guard).
   * @returns The extracted code + the source message.
   */
  async waitForCode(inboxId: string): Promise<{ code: string; message_id: string; from: string; subject: string }>;
  async waitForCode(inboxId: string, opts: {
    fromDomain?: string;
    timeoutMs?: number;
    pollIntervalMs?: number;
    pattern?: string;
  }): Promise<{ code: string; message_id: string; from: string; subject: string }>;
  async waitForCode(inboxId: string, opts: {
    fromDomain?: string;
    timeoutMs?: number;
    pollIntervalMs?: number;
    pattern?: string;
  } = {}): Promise<{ code: string; message_id: string; from: string; subject: string }> {
    const timeout = opts.timeoutMs ?? 120_000;
    const interval = opts.pollIntervalMs ?? 2000;
    const customPattern = opts.pattern;
    // Default: alphanumeric 4–8 chars; digit-presence guard rejects pure words.
    const defaultSource = "\\b([A-Z0-9]{4,8})\\b";
    const codeRegex = new RegExp(customPattern ?? defaultSource, customPattern ? "gi" : "gi");
    const seenMessages = new Set<string>();
    const start = Date.now();

    while (Date.now() - start < timeout) {
      const list = await this.messages.list(inboxId, { limit: 10 });
      for (const thread of list.items) {
        const full = await this.messages.getThread(thread.id);
        // Examine every inbound message (not just the last) so confirm-then-code
        // flows that append a second message are found.
        for (const msg of full.messages) {
          if (seenMessages.has(msg.id)) continue;
          seenMessages.add(msg.id);
          if (msg.direction !== "inbound") continue;
          if (opts.fromDomain && !msg.from.includes(opts.fromDomain)) continue;

          const code = extractVerificationCode(
            msg.subject,
            msg.text_body,
            msg.html_body,
            codeRegex,
            !customPattern,
          );
          if (code) {
            return {
              code,
              message_id: msg.id,
              from: msg.from,
              subject: msg.subject,
            };
          }
        }
      }
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new MyronAIError(408, "timeout", `No verification code found in inbox ${inboxId} after ${timeout}ms`);
  }

  /**
   * Open a raw WebSocket stream for live events. Pass the API key as a ticket.
   * Prefer `subscribe()` for typed events + auto-reconnect.
   */
  stream(): WebSocket {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/v1/stream";
    url.searchParams.set("ticket", this.apiKey);
    return new WebSocket(url.toString());
  }

  /**
   * Subscribe to live events with automatic reconnection (exponential backoff).
   * Calls `onEvent` for each event frame. Returns a function that closes the
   * stream and stops reconnecting.
   */
  subscribe(opts: {
    inboxId?: string;
    eventTypes?: string[];
    onEvent: (event: { type: string; inbox_id: string; org_id: string; at: string; data: unknown }) => void;
    onError?: (err: unknown) => void;
  }): () => void {
    let closed = false;
    let attempt = 0;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (closed) return;
      ws = this.stream();
      ws.onopen = () => {
        attempt = 0;
        ws!.send(JSON.stringify({ type: "subscribe", inbox_id: opts.inboxId, event_types: opts.eventTypes }));
      };
      ws.onmessage = (e: MessageEvent) => {
        try {
          const msg = JSON.parse(typeof e.data === "string" ? e.data : "");
          if (msg.type && msg.type !== "subscribed") opts.onEvent(msg);
        } catch { /* ignore non-JSON */ }
      };
      ws.onerror = (e: unknown) => opts.onError?.(e);
      ws.onclose = () => {
        if (closed) return;
        const delay = Math.min(1000 * 2 ** attempt++, 30_000);
        setTimeout(connect, delay);
      };
    };
    connect();

    return () => {
      closed = true;
      ws?.close();
    };
  }
}

export default MyronAIClient;
