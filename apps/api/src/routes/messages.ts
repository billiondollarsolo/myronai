import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq, sql, inArray, count, not, arrayOverlaps } from "drizzle-orm";
import { SendMessageSchema, ForwardMessageSchema, SearchMessagesSchema, type SendMessage } from "@myronai/contracts";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import { checkInboxAccess, effectiveInboxIds, requireAuth, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { hasScope } from "@myronai/contracts";
import { Errors } from "../lib/errors.js";
import { parsePagination } from "../lib/http.js";
import { getStore } from "@myronai/storage";
import { beginIdempotent, recordIdempotent } from "../lib/idempotency.js";
import { deleteStorageForMessages, deleteStorageForThreads } from "../lib/storage-gc.js";
import { loadInbox } from "./inboxes.js";
import { hybridSearch, embed, embeddingsEnabled, publishCentroidInvalidation } from "@myronai/core";
import {
  buildEmailAddress,
  extractCleanHtml,
  extractCleanText,
  resolveThread,
  snippet,
  touchThread,
} from "@myronai/core";
import { evaluatePolicy } from "../lib/policy.js";
import { enqueue, QUEUES } from "@myronai/queue";

type Vars = { principal: AuthPrincipal };
export const messages = new Hono<{ Variables: Vars }>();

// Shared thread mutation shape (single PATCH + batch-update).
const ThreadUpdateSchema = z.object({
  starred: z.boolean().optional(),
  archived: z.boolean().optional(),
  trashed: z.boolean().optional(),
  unread: z.boolean().optional(),
  add_label: z.string().optional(),
  remove_label: z.string().optional(),
  add_labels: z.array(z.string()).optional(),
  remove_labels: z.array(z.string()).optional(),
  set_labels: z.array(z.string()).optional(),
});
type ThreadUpdate = z.infer<typeof ThreadUpdateSchema>;

/** Require write scopes for flag/label mutations (reader keys must 403). */
function assertThreadWriteScopes(p: AuthPrincipal, body: ThreadUpdate) {
  // Human sessions bypass scope lists (same as requireScope).
  if (p.type === "user") return;
  const flagKeys = ["starred", "archived", "trashed", "unread"] as const;
  if (flagKeys.some((k) => body[k] !== undefined)) {
    if (!hasScope(p.scopes, "messages:write")) {
      throw Errors.forbidden("messages:write scope required to mutate thread flags");
    }
  }
  const labelOps =
    body.add_label !== undefined ||
    body.remove_label !== undefined ||
    body.add_labels !== undefined ||
    body.remove_labels !== undefined ||
    body.set_labels !== undefined;
  if (labelOps && !hasScope(p.scopes, "labels:write")) {
    throw Errors.forbidden("labels:write scope required to mutate thread labels");
  }
}

/** Compute the next label set from add/remove (singular+plural) / set operations. */
function computeThreadLabels(current: string[], body: ThreadUpdate): string[] | undefined {
  if (body.set_labels !== undefined) return body.set_labels;
  const adds = [...(body.add_labels ?? []), ...(body.add_label ? [body.add_label] : [])];
  const removes = [...(body.remove_labels ?? []), ...(body.remove_label ? [body.remove_label] : [])];
  if (adds.length === 0 && removes.length === 0) return undefined;
  const cur = new Set(current);
  for (const a of adds) cur.add(a);
  for (const r of removes) cur.delete(r);
  return [...cur];
}

function threadFlagUpdates(body: ThreadUpdate, nextLabels: string[] | undefined) {
  return {
    ...(body.starred !== undefined ? { starred: body.starred } : {}),
    ...(body.archived !== undefined ? { archived: body.archived } : {}),
    ...(body.trashed !== undefined ? { trashed: body.trashed } : {}),
    ...(body.unread !== undefined ? { unread: body.unread } : {}),
    ...(nextLabels !== undefined ? { labels: nextLabels } : {}),
  };
}

/** Non-throwing inbox-access predicate (for batch filtering). */
function hasInboxAccess(p: AuthPrincipal, orgId: string, inboxId: string): boolean {
  if (p.org_id !== orgId) return false;
  if (p.inbox_ids === null) return true;
  return p.inbox_ids.includes(inboxId);
}

/**
 * Phase 6 feedback ledger: when a human toggles the "spam" label on a thread,
 * record a spam_feedback row (spam on add, ham on remove) and invalidate the
 * worker's per-org centroid cache so retraining picks it up on the next scan.
 *
 * Idempotent-ish: only writes when the thread's spam-membership actually
 * flipped between prev and next label sets, so a no-op label edit (or a repeat
 * mark on an already-spam thread) writes nothing. The caller must already have
 * passed the pod/inbox access check for this thread.
 */
async function recordSpamFeedback(
  p: AuthPrincipal,
  thread: { id: string; org_id: string },
  prevLabels: string[],
  nextLabels: string[] | undefined,
): Promise<void> {
  // api_key actors are still "human" feedback (a person/agent acting on the UI);
  // the auto class is reserved for machine-generated (e.g. bounce) signals.
  if (nextLabels === undefined) return;
  const wasSpam = prevLabels.includes("spam");
  const nowSpam = nextLabels.includes("spam");
  if (wasSpam === nowSpam) return; // no membership change → no feedback

  const label = nowSpam ? "spam" : "ham";
  // Fail-open: a feedback-write error must never block or roll back the user's
  // already-committed thread mutation (PATCH single + batch loop both call this).
  try {
    await db.insert(schema.spam_feedback).values({
      id: `sfb_${randomId().slice(0, 20)}`,
      org_id: thread.org_id,
      message_id: null, // thread-level signal (bulk spam/unspam UI operates on threads)
      thread_id: thread.id,
      label,
      source: "human",
    });
  } catch (e) {
    console.error("[feedback] recordSpamFeedback insert failed:", e instanceof Error ? e.message : e);
    return; // skip cache bust too — nothing changed
  }
  // Best-effort cache bust; never fail the mutation if Redis is down.
  await publishCentroidInvalidation(thread.org_id).catch(() => {});
}

// GET /v1/inboxes/:id/messages — list threads, optionally filtered by folder
messages.get(
  "/v1/inboxes/:id/messages",
  requireAuth(),
  requireScope("messages:read"),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    await checkInboxAccess(p, inbox.org_id, inbox.id);

    const { limit, offset } = parsePagination(c, { defLimit: 50, maxLimit: 100 });
    const folder = c.req.query("folder") ?? "inbox";
    const ascending = c.req.query("ascending") === "true";

    const conds = [eq(schema.threads.inbox_id, inbox.id)];
    switch (folder) {
      case "inbox":
        conds.push(eq(schema.threads.trashed, false));
        break;
      case "starred":
        conds.push(eq(schema.threads.starred, true), eq(schema.threads.trashed, false));
        break;
      case "trash":
        conds.push(eq(schema.threads.trashed, true));
        break;
      case "sent":
        conds.push(
          eq(schema.threads.trashed, false),
          sql`EXISTS (SELECT 1 FROM ${schema.messages} m WHERE m.thread_id = ${schema.threads.id} AND m.direction = 'outbound')`,
        );
        break;
      case "spam":
        conds.push(
          eq(schema.threads.trashed, false),
          arrayOverlaps(schema.threads.labels, ["spam"]),
        );
        break;
      default:
        break;
    }

    // ── P1.5 filters: substring sender/recipient/subject + before/after ──
    const subjectQ = c.req.query("subject");
    if (subjectQ) conds.push(sql`${schema.threads.subject} ILIKE ${"%" + subjectQ + "%"}`);
    // sender/recipient match against the thread's participants array.
    const senderQ = c.req.query("sender");
    if (senderQ) conds.push(sql`EXISTS (SELECT 1 FROM unnest(${schema.threads.participants}) p WHERE p ILIKE ${"%" + senderQ + "%"})`);
    const recipientQ = c.req.query("recipient");
    if (recipientQ) conds.push(sql`EXISTS (SELECT 1 FROM unnest(${schema.threads.participants}) p WHERE p ILIKE ${"%" + recipientQ + "%"})`);
    const before = c.req.query("before");
    if (before) conds.push(sql`${schema.threads.last_message_at} < ${new Date(before)}`);
    const after = c.req.query("after");
    if (after) conds.push(sql`${schema.threads.last_message_at} > ${new Date(after)}`);

    // ── P1.3 verdict segregation: exclude spam/blocked/unauthenticated threads
    // unless the caller opts in via include_* flags. (trash is folder-based.)
    const excludedVerdicts = ["spam", "blocked", "unauthenticated"].filter(
      // The spam folder explicitly shows spam-labeled threads, so don't also
      // exclude them here (that would filter out every row).
      (v) => c.req.query(`include_${v}`) !== "true" && !(folder === "spam" && v === "spam"),
    );
    if (excludedVerdicts.length > 0) {
      conds.push(not(arrayOverlaps(schema.threads.labels, excludedVerdicts)));
    }

    // ── P2.7 keyset (cursor) pagination ──
    // page_token = base64("<last_message_at ISO>|<id>"). Stable under concurrent
    // writes, unlike offset. When present it takes precedence over offset.
    const pageToken = c.req.query("page_token");
    // Cursor predicate is kept OUT of `conds` so the COUNT below reflects the true
    // collection size (folder/filter only). Folding it in would shrink `total` on
    // every page past the first.
    const listConds = [...conds];
    if (pageToken) {
      const decoded = Buffer.from(pageToken, "base64url").toString("utf8");
      const sep = decoded.lastIndexOf("|");
      const curTime = new Date(decoded.slice(0, sep));
      const curId = decoded.slice(sep + 1);
      if (!isNaN(curTime.getTime()) && curId) {
        const curIso = curTime.toISOString();
        listConds.push(
          ascending
            ? sql`(${schema.threads.last_message_at}, ${schema.threads.id}) > (${curIso}::timestamptz, ${curId})`
            : sql`(${schema.threads.last_message_at}, ${schema.threads.id}) < (${curIso}::timestamptz, ${curId})`,
        );
      }
    }

    const whereClause = and(...conds);
    const listWhereClause = and(...listConds);

    const query = db
      .select()
      .from(schema.threads)
      .where(listWhereClause)
      .orderBy(
        ascending ? schema.threads.last_message_at : desc(schema.threads.last_message_at),
        ascending ? schema.threads.id : desc(schema.threads.id),
      )
      .limit(limit);
    const threadRows = await (pageToken ? query : query.offset(offset));

    // True collection count (G8) — separate COUNT(*) for accurate pagination metadata
    const countRows = await db.select({ c: count() }).from(schema.threads).where(whereClause);
    const total = countRows[0]?.c ?? 0;

    // Emit a next_page_token when the page is full (more rows may follow).
    let nextPageToken: string | null = null;
    if (threadRows.length === limit) {
      const last = threadRows[threadRows.length - 1]!;
      nextPageToken = Buffer.from(`${last.last_message_at.toISOString()}|${last.id}`, "utf8").toString("base64url");
    }

    return c.json({ items: threadRows.map(serializeThread), total, limit, offset, folder, next_page_token: nextPageToken });
  },
);

// PATCH /v1/threads/:id — toggle starred/archived/trashed + apply/remove labels
messages.patch(
  "/v1/threads/:id",
  requireAuth(),
  requireScope("messages:read"),
  zValidator("json", ThreadUpdateSchema),
  async (c) => {
    const body = c.req.valid("json");
    const threadId = c.req.param("id");

    // Load the thread to verify access
    const threadRows = await db.select().from(schema.threads).where(eq(schema.threads.id, threadId)).limit(1);
    const thread = threadRows[0];
    if (!thread) throw Errors.notFound("Thread not found");

    const p = c.get("principal")!;
    await checkInboxAccess(p, thread.org_id, thread.inbox_id);
    assertThreadWriteScopes(p, body);

    const nextLabels = computeThreadLabels(thread.labels, body);
    const [updated] = await db
      .update(schema.threads)
      .set(threadFlagUpdates(body, nextLabels))
      .where(eq(schema.threads.id, threadId))
      .returning();

    await recordSpamFeedback(p, thread, thread.labels, nextLabels);

    return c.json(serializeThread(updated!));
  },
);

// ── batch thread ops (P1.2) ─────────────────────────────────────────────────

// POST /v1/threads/batch-get — fetch many threads by id. Foreign/inaccessible
// ids are silently omitted (not an error), so a bad id can't 500 the batch.
messages.post(
  "/v1/threads/batch-get",
  requireAuth(),
  requireScope("messages:read"),
  zValidator("json", z.object({ ids: z.array(z.string()).min(1).max(200) })),
  async (c) => {
    const p = c.get("principal")!;
    const { ids } = c.req.valid("json");
    const rows = await db
      .select()
      .from(schema.threads)
      .where(and(eq(schema.threads.org_id, p.org_id), inArray(schema.threads.id, ids)));
    const podIds = p.pod_id != null ? new Set(await effectiveInboxIds(p)) : null;
    const accessible = rows.filter(
      (t) => hasInboxAccess(p, t.org_id, t.inbox_id) && (!podIds || podIds.has(t.inbox_id)),
    );
    return c.json({ items: accessible.map(serializeThread), total: accessible.length });
  },
);

// POST /v1/threads/batch-update — apply the same flag/label mutation to many threads.
messages.post(
  "/v1/threads/batch-update",
  requireAuth(),
  requireScope("messages:read"),
  zValidator("json", ThreadUpdateSchema.extend({ ids: z.array(z.string()).min(1).max(200) })),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    assertThreadWriteScopes(p, body);
    const rows = await db
      .select()
      .from(schema.threads)
      .where(and(eq(schema.threads.org_id, p.org_id), inArray(schema.threads.id, body.ids)));
    const podIds = p.pod_id != null ? new Set(await effectiveInboxIds(p)) : null;
    const accessible = rows.filter(
      (t) => hasInboxAccess(p, t.org_id, t.inbox_id) && (!podIds || podIds.has(t.inbox_id)),
    );

    const updated: string[] = [];
    for (const thread of accessible) {
      const nextLabels = computeThreadLabels(thread.labels, body);
      await db.update(schema.threads).set(threadFlagUpdates(body, nextLabels)).where(eq(schema.threads.id, thread.id));
      await recordSpamFeedback(p, thread, thread.labels, nextLabels);
      updated.push(thread.id);
    }
    return c.json({ updated, count: updated.length });
  },
);

// GET /v1/messages/search — hybrid full-text + semantic search.
// Declared BEFORE /v1/messages/:id so "search" isn't captured as an id.
messages.get("/v1/messages/search", requireAuth(), requireScope("messages:search"), async (c) => {
  const p = c.get("principal")!;
  const q = c.req.query("q");
  if (!q) throw Errors.validation("Missing query param 'q'");
  // Clamp to SearchMessagesSchema bounds (max 100) even when query is free-form.
  const { limit, offset } = parsePagination(c, { defLimit: 50, maxLimit: 100 });
  const semantic = c.req.query("semantic") !== "false";
  void SearchMessagesSchema; // wired via parsePagination clamp matching schema max

  let queryEmbedding: number[] | null = null;
  if (semantic && embeddingsEnabled()) {
    try {
      queryEmbedding = await embed(q);
    } catch {
      queryEmbedding = null; // provider error → FTS only
    }
  }

  const inboxIds = await effectiveInboxIds(p);
  const result = await hybridSearch({
    org_id: p.org_id,
    inbox_ids: inboxIds,
    query: q,
    queryEmbedding,
    limit,
    offset,
  });

  // ── Fold attachment text into search ──
  // Messages whose extracted attachment text matches the query but whose body
  // did not are surfaced too. Uses the SAME pod-safe filters (org + effective
  // inbox ids) as the body search. Merged de-duped by message_id, appended
  // after body hits (which already rank by relevance). Best-effort: any error
  // (e.g. missing search_text column pre-migration) leaves body results intact.
  let attachmentHits: Record<string, unknown>[] = [];
  try {
    attachmentHits = await searchAttachmentText(q, p.org_id, inboxIds, limit, offset);
  } catch {
    attachmentHits = [];
  }
  const seen = new Set(
    (result.items as unknown as Record<string, unknown>[]).map((it) => it.message_id as string),
  );
  const merged = [
    ...(result.items as unknown as Record<string, unknown>[]),
    ...attachmentHits.filter((it) => !seen.has(it.message_id as string)),
  ];

  // Attach match highlights per hit (subject + body), AgentMail-style.
  const items = merged.map((it) => ({
    ...it,
    highlights: highlightHit(q, it),
  }));

  return c.json({ items, total: items.length, limit, offset, mode: result.mode });
});

// Full-text search over extracted attachment text (attachments.search_text),
// joined to the parent message. Applies the same org + inbox pod-safe filters
// as the body search and returns the HybridSearchResult shape so results merge
// cleanly with hybridSearch output. semantic_score is 0 (keyword-only).
async function searchAttachmentText(
  query: string,
  orgId: string,
  inboxIds: string[] | null,
  limit: number,
  offset: number,
): Promise<Record<string, unknown>[]> {
  const inboxFilter = inboxIds
    ? sql`AND m.inbox_id = ANY(${inboxIds}::text[])`
    : sql``;
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT m.id AS message_id, m.thread_id, m.inbox_id, m.subject, m.from_address,
           LEFT(coalesce(a.search_text, ''), 200) AS snippet,
           ts_rank(to_tsvector('english', coalesce(a.search_text, '')), plainto_tsquery('english', ${query})) AS fts_rank,
           0::float AS semantic_score,
           ts_rank(to_tsvector('english', coalesce(a.search_text, '')), plainto_tsquery('english', ${query})) AS combined_score
    FROM ${sql.identifier("attachments")} a
    JOIN ${sql.identifier("messages")} m ON m.id = a.message_id
    WHERE m.org_id = ${orgId} ${inboxFilter}
      AND a.search_text IS NOT NULL
      AND to_tsvector('english', coalesce(a.search_text, '')) @@ plainto_tsquery('english', ${query})
    ORDER BY combined_score DESC, m.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  return rows as unknown as Record<string, unknown>[];
}

// Build <mark>-wrapped snippets for the query terms found in a search hit.
function highlightHit(query: string, hit: Record<string, unknown>): { field: string; snippet: string }[] {
  const terms = query.split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2);
  if (terms.length === 0) return [];
  const re = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
  const out: { field: string; snippet: string }[] = [];
  for (const field of ["subject", "extracted_text", "text_body", "snippet"]) {
    const raw = hit[field];
    if (typeof raw !== "string" || !raw) continue;
    const idx = raw.search(re);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 40);
    const window = raw.slice(start, start + 160);
    out.push({ field, snippet: (start > 0 ? "…" : "") + window.replace(re, "<mark>$1</mark>") });
    if (out.length >= 2) break;
  }
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// GET /v1/messages/:id
messages.get("/v1/messages/:id", requireAuth(), requireScope("messages:read"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db.select().from(schema.messages).where(eq(schema.messages.id, id)).limit(1);
  const msg = rows[0];
  if (!msg) throw Errors.notFound("Message not found");
  await checkInboxAccess(p, msg.org_id, msg.inbox_id);

  const attachments = await db
    .select()
    .from(schema.attachments)
    .where(eq(schema.attachments.message_id, msg.id));

  return c.json(serializeMessage(msg, attachments));
});

// GET /v1/messages/:id/raw — original EML
messages.get("/v1/messages/:id/raw", requireAuth(), requireScope("messages:read"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db.select().from(schema.messages).where(eq(schema.messages.id, id)).limit(1);
  const msg = rows[0];
  if (!msg) throw Errors.notFound("Message not found");
  await checkInboxAccess(p, msg.org_id, msg.inbox_id);
  if (!msg.raw_eml_ref) throw Errors.notFound("No raw EML stored for this message");
  const buf = await getStore().get(msg.raw_eml_ref);
  return new Response(new Uint8Array(buf), {
    headers: { "content-type": "message/rfc822", "content-disposition": `inline; filename="${msg.message_id_header ?? id}.eml"` },
  });
});

// GET /v1/messages/:thread_id/thread — full thread
messages.get("/v1/threads/:tid", requireAuth(), requireScope("messages:read"), async (c) => {
  const p = c.get("principal")!;
  const tid = c.req.param("tid");
  const threadRows = await db.select().from(schema.threads).where(eq(schema.threads.id, tid)).limit(1);
  const thread = threadRows[0];
  if (!thread) throw Errors.notFound("Thread not found");
  await checkInboxAccess(p, thread.org_id, thread.inbox_id);

  const msgs = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.thread_id, tid))
    .orderBy(schema.messages.created_at);

  return c.json({ ...serializeThread(thread), messages: msgs.map((m) => serializeMessage(m)) });
});

// ── Attachments (G2/G7) ─────────────────────────────────────────────────────

// GET /v1/messages/:id/attachments — list attachments on a message
messages.get("/v1/messages/:id/attachments", requireAuth(), requireScope("attachments:read"), async (c) => {
  const p = c.get("principal")!;
  const msg = await loadMessageForPrincipal(c.req.param("id"), p);
  const rows = await db.select().from(schema.attachments).where(eq(schema.attachments.message_id, msg.id));
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/messages/:id/attachments/:aid/download — stream attachment bytes
messages.get("/v1/messages/:id/attachments/:aid/download", requireAuth(), requireScope("attachments:read"), async (c) => {
  const p = c.get("principal")!;
  const msg = await loadMessageForPrincipal(c.req.param("id"), p);
  const rows = await db
    .select()
    .from(schema.attachments)
    .where(and(eq(schema.attachments.id, c.req.param("aid")), eq(schema.attachments.message_id, msg.id)))
    .limit(1);
  const att = rows[0];
  if (!att) throw Errors.notFound("Attachment not found");
  const buf = await getStore().get(att.storage_key);
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": att.content_type,
      "content-disposition": `attachment; filename="${att.filename}"`,
      "content-length": String(buf.length),
    },
  });
});

// GET /v1/threads/:tid/attachments — list attachments across a thread
messages.get("/v1/threads/:tid/attachments", requireAuth(), requireScope("attachments:read"), async (c) => {
  const p = c.get("principal")!;
  const tid = c.req.param("tid");
  const threadRows = await db.select().from(schema.threads).where(eq(schema.threads.id, tid)).limit(1);
  const thread = threadRows[0];
  if (!thread) throw Errors.notFound("Thread not found");
  await checkInboxAccess(p, thread.org_id, thread.inbox_id);
  const msgIds = (await db.select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.thread_id, tid))).map((m) => m.id);
  if (!msgIds.length) return c.json({ items: [], total: 0 });
  const rows = await db.select().from(schema.attachments).where(inArray(schema.attachments.message_id, msgIds));
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/threads/:tid/attachments/:aid/download
messages.get("/v1/threads/:tid/attachments/:aid/download", requireAuth(), requireScope("attachments:read"), async (c) => {
  const p = c.get("principal")!;
  const tid = c.req.param("tid");
  const threadRows = await db.select().from(schema.threads).where(eq(schema.threads.id, tid)).limit(1);
  const thread = threadRows[0];
  if (!thread) throw Errors.notFound("Thread not found");
  await checkInboxAccess(p, thread.org_id, thread.inbox_id);
  // Constrain attachment to messages in this thread (prevents cross-tenant IDOR
  // via an arbitrary att_ id on a thread the caller can see).
  const msgIds = (
    await db.select({ id: schema.messages.id }).from(schema.messages).where(eq(schema.messages.thread_id, tid))
  ).map((m) => m.id);
  if (!msgIds.length) throw Errors.notFound("Attachment not found");
  const rows = await db
    .select()
    .from(schema.attachments)
    .where(and(eq(schema.attachments.id, c.req.param("aid")), inArray(schema.attachments.message_id, msgIds)))
    .limit(1);
  const att = rows[0];
  if (!att) throw Errors.notFound("Attachment not found");
  const buf = await getStore().get(att.storage_key);
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": att.content_type,
      "content-disposition": `attachment; filename="${att.filename}"`,
      "content-length": String(buf.length),
    },
  });
});

// ── Forward (G3) ────────────────────────────────────────────────────────────

// POST /v1/messages/:id/forward — forward a message to new recipients
messages.post(
  "/v1/messages/:id/forward",
  requireAuth(),
  requireScope("messages:forward"),
  zValidator("json", ForwardMessageSchema),
  async (c) => {
    const p = c.get("principal")!;
    const original = await loadMessageForPrincipal(c.req.param("id"), p);
    const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, original.inbox_id)).limit(1))[0]!;
    const body = c.req.valid("json");

    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      const gate = await beginIdempotent(p, idempKey, {
        method: c.req.method,
        path: c.req.path,
        body: typeof body !== "undefined" ? body : undefined,
      });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    // Compose forwarded body — include original content if no explicit text/html given.
    const fwdText = body.text ?? `\n\n---------- Forwarded message ----------\nFrom: ${original.from_address}\nSubject: ${original.subject}\n\n${original.text_body ?? ""}`;
    const fwdHtml = body.html ?? original.html_body ?? null;

    const sendBody: SendMessage = {
      to: body.to,
      cc: body.cc,
      bcc: body.bcc,
      subject: `Fwd: ${original.subject}`,
      text: fwdText,
      html: fwdHtml ?? undefined,
      attachments: body.attachments,
    };

    const result = await sendOrQueue({ inbox, principal: p, body: sendBody, forwardOf: original });
    const status = "status" in result && result.status === "pending_approval" ? 202 : 201;
    if (idempKey) await recordIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body: typeof body !== "undefined" ? body : undefined }, status, result);
    return c.json(result as Record<string, unknown>, status);
  },
);

// ── Delete (G4) ─────────────────────────────────────────────────────────────

// DELETE /v1/messages/:id — hard delete a single message
messages.delete("/v1/messages/:id", requireAuth(), requireScope("messages:delete"), async (c) => {
  const p = c.get("principal")!;
  const msg = await loadMessageForPrincipal(c.req.param("id"), p);
  // Reap object storage before the DB cascade drops the keys.
  await deleteStorageForMessages([msg.id]);
  await db.delete(schema.messages).where(eq(schema.messages.id, msg.id));
  return c.json({ deleted: true, id: msg.id });
});

// DELETE /v1/threads/:id — trash (or hard-delete) an entire thread
messages.delete("/v1/threads/:id", requireAuth(), requireScope("messages:delete"), async (c) => {
  const p = c.get("principal")!;
  const threadRows = await db.select().from(schema.threads).where(eq(schema.threads.id, c.req.param("id"))).limit(1);
  const thread = threadRows[0];
  if (!thread) throw Errors.notFound("Thread not found");
  await checkInboxAccess(p, thread.org_id, thread.inbox_id);
  const hard = c.req.query("hard") === "true";
  if (hard) {
    await deleteStorageForThreads([thread.id]);
    await db.delete(schema.threads).where(eq(schema.threads.id, thread.id));
  } else {
    await db.update(schema.threads).set({ trashed: true }).where(eq(schema.threads.id, thread.id));
  }
  return c.json({ deleted: true, id: thread.id, hard });
});

// POST /v1/inboxes/:id/messages — send (subject to approval policy)
messages.post(
  "/v1/inboxes/:id/messages",
  requireAuth(),
  requireScope("messages:send"),
  zValidator("json", SendMessageSchema),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    await checkInboxAccess(p, inbox.org_id, inbox.id);
    const body = c.req.valid("json");

    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      const gate = await beginIdempotent(p, idempKey, {
        method: c.req.method,
        path: c.req.path,
        body: typeof body !== "undefined" ? body : undefined,
      });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    const result = await sendOrQueue({ inbox, principal: p, body, replyToMessageId: body.reply_to_message_id });
    const status = "status" in result && result.status === "pending_approval" ? 202 : 201;
    if (idempKey) await recordIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body: typeof body !== "undefined" ? body : undefined }, status, result);
    return c.json(result as Record<string, unknown>, status);
  },
);

/**
 * Shared send-or-queue logic: evaluates the approval policy and either creates
 * a pending draft (for human approval) or creates + enqueues the outbound
 * message. Returns the serialized response object.
 */
async function sendOrQueue(opts: {
  inbox: typeof schema.inboxes.$inferSelect;
  principal: AuthPrincipal;
  body: SendMessage;
  replyToMessageId?: string;
  forwardOf?: typeof schema.messages.$inferSelect;
  /** Explicit action type for policy evaluation (defaults to reply/send by context). */
  actionType?: "send" | "reply" | "reply_all" | "forward";
}): Promise<Record<string, unknown>> {
  const { inbox, principal: p, body, replyToMessageId, forwardOf } = opts;
  const actionType = opts.actionType ?? (forwardOf ? "forward" : replyToMessageId ? "reply" : "send");
  const text = body.text ?? "";
  const html = body.html ?? "";
  const hasAttachment = !!body.attachments?.length;
  const messageSize = Buffer.byteLength(text + html + JSON.stringify(body.attachments ?? []), "utf8");

  // Validate send-as: if body.from is set, it must be an alias/primary of this inbox
  if (body.from) {
    const { isAliasOfMailbox } = await import("@myronai/core");
    const valid = await isAliasOfMailbox(body.from, inbox.id);
    if (!valid) {
      throw Errors.forbidden(`Cannot send as ${body.from} — not an alias of this mailbox`);
    }
  }

  // Directional allow/block lists (P1.4): gate outbound recipients before policy.
  {
    const { evaluateList } = await import("@myronai/core");
    const direction = actionType === "reply" || actionType === "reply_all" ? "reply" : "send";
    const recipients = [...body.to, ...(body.cc ?? []), ...(body.bcc ?? [])];
    const decision = await evaluateList({ org_id: p.org_id, inbox_id: inbox.id, direction, addresses: recipients });
    if (decision.blocked.length > 0) {
      throw Errors.forbidden(`Recipient(s) blocked by list policy: ${decision.blocked.join(", ")}`);
    }
    if (decision.notAllowed.length > 0) {
      throw Errors.forbidden(`Recipient(s) not on the allow-list: ${decision.notAllowed.join(", ")}`);
    }
  }

  const internalDomains = (await db
    .select({ name: schema.domains.name })
    .from(schema.domains)
    .where(eq(schema.domains.org_id, p.org_id))).map((d) => d.name.toLowerCase());

  const decision = await evaluatePolicy({
    agent_id: p.agent_id ?? null,
    inbox_id: inbox.id,
    org_id: p.org_id,
    action_type: actionType,
    recipients: [...body.to, ...(body.cc ?? []), ...(body.bcc ?? [])],
    subject: body.subject,
    has_attachment: hasAttachment,
    message_size: messageSize,
    internal_domains: internalDomains,
  });

  if (decision.effect === "deny") {
    throw Errors.forbidden(decision.reason ?? "Action denied by approval policy");
  }

  if (decision.effect === "require_approval") {
    const draftId = `draft_${randomId().slice(0, 20)}`;
    const policy = await db
      .select()
      .from(schema.approval_policies)
      .where(eq(schema.approval_policies.id, decision.matched_policy_id ?? ""))
      .limit(1);
    const expiresAt = policy[0]?.auto_reject_after_minutes
      ? new Date(Date.now() + policy[0].auto_reject_after_minutes * 60_000)
      : null;

    const [draft] = await db
      .insert(schema.drafts)
      .values({
        id: draftId,
        org_id: p.org_id,
        inbox_id: inbox.id,
        agent_id: p.agent_id ?? null,
        to_addresses: body.to,
        cc_addresses: body.cc ?? [],
        bcc_addresses: body.bcc ?? [],
        subject: body.subject,
        text_body: text,
        html_body: html,
        state: "pending_approval",
        created_by_policy_id: decision.matched_policy_id ?? null,
        reply_to_message_id: replyToMessageId ?? null,
        expires_at: expiresAt,
      })
      .returning();

    const [req] = await db
      .insert(schema.approval_requests)
      .values({
        id: `apr_${randomId().slice(0, 20)}`,
        org_id: p.org_id,
        policy_id: decision.matched_policy_id ?? null,
        agent_id: p.agent_id ?? null,
        draft_id: draftId,
        action_type: actionType,
        payload: body as unknown as Record<string, unknown>,
        status: "pending",
        expires_at: expiresAt,
      })
      .returning();

    return {
      ...serializeDraft(draft!),
      approval_request_id: req!.id,
      status: "pending_approval",
      message: "Message queued for human approval",
    };
  }

  // effect === "allow"
  const message = await createOutboundMessage({ inbox, principal: p, body, replyToMessageId, forwardOf });
  await enqueue(QUEUES.outbound, { message_id: message.id }, { jobId: message.id });
  return serializeMessage(message) as unknown as Record<string, unknown>;
}

// POST /v1/messages/:id/reply
messages.post(
  "/v1/messages/:id/reply",
  requireAuth(),
  requireScope("messages:reply"),
  zValidator("json", SendMessageSchema.partial({ to: true, subject: true })),
  async (c) => {
    const p = c.get("principal")!;
    const original = await loadMessageForPrincipal(c.req.param("id"), p);
    const body = c.req.valid("json");
    const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, original.inbox_id)).limit(1))[0]!;

    // Resolve effective recipients (default to the original sender)
    const effectiveTo = body.to && body.to.length ? body.to : [original.from_address];
    const effectiveBody: SendMessage = {
      ...body,
      to: effectiveTo,
      subject: body.subject ?? original.subject,
      reply_to_message_id: original.id,
    };

    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      const gate = await beginIdempotent(p, idempKey, {
        method: c.req.method,
        path: c.req.path,
        body: typeof body !== "undefined" ? body : undefined,
      });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    const result = await sendOrQueue({ inbox, principal: p, body: effectiveBody, replyToMessageId: original.id });
    const status = "status" in result && result.status === "pending_approval" ? 202 : 201;
    if (idempKey) await recordIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body: typeof body !== "undefined" ? body : undefined }, status, result);
    return c.json(result as Record<string, unknown>, status);
  },
);

// POST /v1/messages/:id/reply-all — reply to sender + all original recipients
messages.post(
  "/v1/messages/:id/reply-all",
  requireAuth(),
  requireScope("messages:reply"),
  zValidator("json", SendMessageSchema.partial({ to: true, subject: true })),
  async (c) => {
    const p = c.get("principal")!;
    const original = await loadMessageForPrincipal(c.req.param("id"), p);
    const body = c.req.valid("json");
    const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, original.inbox_id)).limit(1))[0]!;

    // Own addresses to exclude from the recipient set (primary + aliases).
    const aliasRows = await db
      .select({ email: schema.mailbox_aliases.email_address })
      .from(schema.mailbox_aliases)
      .where(eq(schema.mailbox_aliases.mailbox_id, inbox.id));
    const own = new Set([inbox.email_address.toLowerCase(), ...aliasRows.map((a) => a.email.toLowerCase())]);

    // Recipients = original sender + original To + original Cc, minus our own addresses, deduped.
    const seen = new Set<string>();
    const collect = (addr: string) => {
      const a = addr.trim();
      const key = a.toLowerCase();
      if (!a || own.has(key) || seen.has(key)) return null;
      seen.add(key);
      return a;
    };
    const to = [original.from_address, ...original.to_addresses].map(collect).filter((a): a is string => !!a);
    const cc = original.cc_addresses.map(collect).filter((a): a is string => !!a);

    // Caller-supplied to/cc override the computed set when provided.
    const effectiveBody: SendMessage = {
      ...body,
      to: body.to && body.to.length ? body.to : to,
      cc: body.cc ?? (cc.length ? cc : undefined),
      subject: body.subject ?? original.subject,
      reply_to_message_id: original.id,
    };
    if (!effectiveBody.to.length) throw Errors.validation("No recipients for reply-all");

    const idempKey = c.req.header("idempotency-key");
    if (idempKey) {
      const gate = await beginIdempotent(p, idempKey, {
        method: c.req.method,
        path: c.req.path,
        body: typeof body !== "undefined" ? body : undefined,
      });
      if (gate.kind === "conflict") throw Errors.conflict("Idempotency-Key reused with a different request");
      if (gate.kind === "replay") return c.json(gate.body, gate.status as 200);
    }

    const result = await sendOrQueue({
      inbox,
      principal: p,
      body: effectiveBody,
      replyToMessageId: original.id,
      actionType: "reply_all",
    });
    const status = "status" in result && result.status === "pending_approval" ? 202 : 201;
    if (idempKey) await recordIdempotent(p, idempKey, { method: c.req.method, path: c.req.path, body: typeof body !== "undefined" ? body : undefined }, status, result);
    return c.json(result as Record<string, unknown>, status);
  },
);

// ── outbound message creation ───────────────────────────────────────────
export async function createOutboundMessage(opts: {
  inbox: typeof schema.inboxes.$inferSelect;
  principal: AuthPrincipal;
  body: import("@myronai/contracts").SendMessage;
  replyToMessageId?: string;
  forwardOf?: typeof schema.messages.$inferSelect;
}): Promise<typeof schema.messages.$inferSelect> {
  const { inbox, principal, body, replyToMessageId, forwardOf } = opts;
  const text = body.text ?? "";
  const html = body.html ?? "";

  // Resolve thread
  let inReplyTo: string | null = null;
  let references: string[] = [];
  let subject = body.subject;
  if (replyToMessageId) {
    const orig = await db.select().from(schema.messages).where(eq(schema.messages.id, replyToMessageId)).limit(1);
    if (orig[0]) {
      inReplyTo = orig[0].message_id_header;
      references = [...(orig[0].references ?? []), orig[0].message_id_header].filter(Boolean) as string[];
      if (!subject.toLowerCase().startsWith("re:")) subject = `Re: ${orig[0].subject}`;
    }
  }
  if (forwardOf) {
    // Forwarding: thread on the forwarded message's headers + `Fwd:` subject
    references = [...(forwardOf.references ?? []), forwardOf.message_id_header].filter(Boolean) as string[];
    inReplyTo = forwardOf.message_id_header;
    if (!subject.toLowerCase().startsWith("fwd:")) subject = `Fwd: ${forwardOf.subject}`;
  }

  const { thread_id } = await resolveThread({
    inbox_id: inbox.id,
    org_id: inbox.org_id,
    subject,
    in_reply_to: inReplyTo,
    references,
    participants: [inbox.email_address, ...body.to, ...(body.cc ?? [])],
  });

  const msgIdHeader = `<${randomId()}@myronai>`;
  const id = `msg_${randomId().slice(0, 20)}`;
  const [created] = await db
    .insert(schema.messages)
    .values({
      id,
      org_id: inbox.org_id,
      thread_id,
      inbox_id: inbox.id,
      // Use send-as address if provided and validated, else the inbox primary
      from_address: body.from ?? inbox.email_address,
      to_addresses: body.to,
      cc_addresses: body.cc ?? [],
      bcc_addresses: body.bcc ?? [],
      subject,
      text_body: text,
      html_body: html,
      extracted_text: extractCleanText(text),
      extracted_html: extractCleanHtml(html),
      direction: "outbound",
      status: "queued",
      message_id_header: msgIdHeader,
      in_reply_to: inReplyTo,
      references: references,
    })
    .returning();

  // ── Persist outbound attachments (G1 fix) ──
  // Previously the send path accepted attachments[] but dropped them — they
  // never reached storage or the DB, so the outbound worker couldn't attach them.
  if (body.attachments?.length) {
    const store = getStore();
    const { fetchSafely } = await import("@myronai/core");
    for (const att of body.attachments) {
      let content: Buffer;
      let contentType = att.content_type ?? "application/octet-stream";
      if (att.url) {
        // Server-side fetch with SSRF guard + size cap.
        const fetched = await fetchSafely(att.url);
        content = fetched.buffer;
        if (!att.content_type) contentType = fetched.contentType;
      } else {
        content = Buffer.from(att.data!, "base64");
      }
      const attId = `att_${randomId().slice(0, 16)}`;
      // Include attachment id so same-named parts never collide in storage.
      const storageKey = `attachments/${id}/${attId}/${att.filename}`;
      await store.put(storageKey, content, contentType);
      await db.insert(schema.attachments).values({
        id: attId,
        message_id: id,
        filename: att.filename,
        content_type: contentType,
        size: content.length,
        storage_key: storageKey,
        // content_id present or disposition=inline → treat as an inline (CID) part.
        cid: att.content_id ?? (att.content_disposition === "inline" ? `${randomId().slice(0, 12)}@myronai` : null),
      });
    }
  }

  await touchThread(thread_id, text);
  return created!;
}

// ── loaders ──────────────────────────────────────────────────────────────
export async function loadMessageForPrincipal(id: string, p: AuthPrincipal) {
  const rows = await db.select().from(schema.messages).where(eq(schema.messages.id, id)).limit(1);
  const msg = rows[0];
  if (!msg) throw Errors.notFound("Message not found");
  await checkInboxAccess(p, msg.org_id, msg.inbox_id);
  return msg;
}

// ── serializers ──────────────────────────────────────────────────────────
export function serializeMessage(
  m: typeof schema.messages.$inferSelect,
  attachments: typeof schema.attachments.$inferSelect[] = [],
) {
  return {
    id: m.id,
    org_id: m.org_id,
    thread_id: m.thread_id,
    inbox_id: m.inbox_id,
    from: m.from_address,
    to: m.to_addresses,
    cc: m.cc_addresses,
    bcc: m.bcc_addresses,
    subject: m.subject,
    text_body: m.text_body,
    html_body: m.html_body,
    extracted_text: m.extracted_text,
    extracted_html: m.extracted_html,
    raw_eml_ref: m.raw_eml_ref,
    direction: m.direction,
    status: m.status,
    verdict: m.verdict,
    scanner_results: m.scanner_results,
    message_id_header: m.message_id_header,
    in_reply_to: m.in_reply_to,
    references: m.references,
    created_at: m.created_at.toISOString(),
    attachments: attachments.map((a) => ({
      id: a.id,
      message_id: a.message_id,
      filename: a.filename,
      content_type: a.content_type,
      size: a.size,
      storage_key: a.storage_key,
      cid: a.cid,
    })),
  };
}

export function serializeThread(t: typeof schema.threads.$inferSelect) {
  return {
    id: t.id,
    org_id: t.org_id,
    inbox_id: t.inbox_id,
    subject: t.subject,
    snippet: t.snippet,
    last_message_at: t.last_message_at.toISOString(),
    labels: t.labels,
    participants: t.participants,
    unread: t.unread,
    message_count: t.message_count,
    created_at: t.created_at.toISOString(),
    starred: t.starred,
    archived: t.archived,
    trashed: t.trashed,
  };
}

export function serializeDraft(d: typeof schema.drafts.$inferSelect) {
  return {
    id: d.id,
    org_id: d.org_id,
    inbox_id: d.inbox_id,
    agent_id: d.agent_id,
    to: d.to_addresses,
    cc: d.cc_addresses,
    bcc: d.bcc_addresses,
    subject: d.subject,
    text: d.text_body,
    html: d.html_body,
    state: d.state,
    created_by_policy_id: d.created_by_policy_id,
    reply_to_message_id: d.reply_to_message_id,
    decided_at: d.decided_at?.toISOString() ?? null,
    decided_by: d.decided_by,
    expires_at: d.expires_at?.toISOString() ?? null,
    send_at: d.send_at?.toISOString() ?? null,
    send_status: d.send_status ?? null,
    created_at: d.created_at.toISOString(),
  };
}
