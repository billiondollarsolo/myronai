import { and, asc, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";

/**
 * Shared mail utilities used by both the API and the worker. Kept here so the
 * threading / extraction logic never diverges between the two apps.
 */

/**
 * Resolve (or create) a thread for an incoming/outgoing message.
 *
 * Threading uses RFC 5322 headers first (In-Reply-To / References), then falls
 * back to a normalized subject + participant set within the same inbox.
 */
export async function resolveThread(opts: {
  inbox_id: string;
  org_id: string;
  subject: string;
  in_reply_to?: string | null;
  references?: string[];
  participants: string[];
}): Promise<{ thread_id: string; created: boolean }> {
  const { inbox_id, org_id, subject, in_reply_to, references, participants } = opts;

  // 1. Link by In-Reply-To / References message-id headers
  if (in_reply_to || (references && references.length)) {
    const msgIds = [in_reply_to, ...(references ?? [])].filter(Boolean) as string[];
    for (const mid of msgIds) {
      const linked = await db
        .select({ thread_id: schema.messages.thread_id })
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.inbox_id, inbox_id),
            eq(schema.messages.message_id_header, mid),
          ),
        )
        .limit(1);
      if (linked[0]) {
        return { thread_id: linked[0].thread_id, created: false };
      }
    }
  }

  // 2. Normalized subject within inbox
  const normalized = normalizeSubject(subject);
  if (normalized) {
    const existing = await db
      .select()
      .from(schema.threads)
      .where(and(eq(schema.threads.inbox_id, inbox_id), eq(schema.threads.subject, normalized)))
      .orderBy(asc(schema.threads.created_at))
      .limit(1);
    if (existing[0]) {
      return { thread_id: existing[0].id, created: false };
    }
  }

  // 3. New thread
  const id = `thr_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const uniqueParticipants = [...new Set(participants.map((p) => p.toLowerCase()))];
  await db.insert(schema.threads).values({
    id,
    org_id,
    inbox_id,
    subject: normalized || subject,
    snippet: "",
    labels: [],
    participants: uniqueParticipants,
    unread: true,
    message_count: 0,
  });
  return { thread_id: id, created: true };
}

export function normalizeSubject(subject: string): string {
  return subject.replace(/^(\s*(re|fw|fwd|aw|tr):\s*)+/gi, "").trim();
}

/** Strip quoted reply/forward history from plaintext (agent-friendly). */
export function extractCleanText(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .+ wrote:\s*$/i.test(line.trim())) break;
    if (/^-+\s*Original Message\s*-+/i.test(line.trim())) break;
    if (/^From:\s+.+$/i.test(line.trim()) && out.length > 0) break;
    if (/^>\s?/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").trim() || text.trim();
}

/** Strip quoted blocks from HTML (best-effort). */
export function extractCleanHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  return html
    .replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/gi, "")
    .replace(/<div[^>]*class="?gmail_quote"?[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<!--[^]*?-->/g, "")
    .trim();
}

export function snippet(text: string | null | undefined, max = 140): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "…" : flat;
}

/** Update thread metadata after a message is added. */
export async function touchThread(thread_id: string, snippet_text: string | null): Promise<{ inbox_id: string; org_id: string; message_count: number }> {
  const msgs = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(eq(schema.messages.thread_id, thread_id));
  const [updated] = await db
    .update(schema.threads)
    .set({
      last_message_at: new Date(),
      message_count: msgs.length,
      snippet: snippet(snippet_text, 200),
      unread: true,
    })
    .where(eq(schema.threads.id, thread_id))
    .returning({ inbox_id: schema.threads.inbox_id, org_id: schema.threads.org_id, message_count: schema.threads.message_count });
  return updated ?? { inbox_id: "", org_id: "", message_count: msgs.length };
}

export function buildEmailAddress(localPart: string, domainName: string): string {
  return `${localPart}@${domainName}`;
}

export function randomLocalPart(len = 10): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) out += alphabet[bytes[i]! % alphabet.length];
  return out;
}
