import { and, eq, isNull, lt, or, isNotNull, inArray } from "drizzle-orm";
import { Worker } from "bullmq";
import { getDb, schema } from "@myronai/db";
import { enqueue, QUEUES, type WebhookJob } from "@myronai/queue";
import { publishEvent, makeEvent, cleanupExpiredEvents, resolveThread, extractCleanText, extractCleanHtml, touchThread } from "@myronai/core";
import { randomId } from "@myronai/config";

/**
 * Dispatch scheduled drafts whose send_at has arrived. Builds an outbound
 * message from the draft and enqueues it, mirroring the API's saved-draft send
 * path. Approval is enforced at SCHEDULE time (the API's draft create/patch/send
 * handlers run evaluatePolicy before a draft may enter send_status="scheduled"),
 * so only policy-cleared, state="draft" drafts ever reach this sweep — it never
 * needs to re-check policy. The state="draft" predicate below is the belt.
 */
async function sweepScheduledDrafts(): Promise<{ sent: number; failed: number }> {
  const db = getDb();
  const now = new Date();
  let sent = 0;
  let failed = 0;

  // Only dispatch unheld drafts (state="draft"). pending_approval / rejected /
  // expired must never ride the scheduled-send path even if send_status was set.
  const due = await db
    .select()
    .from(schema.drafts)
    .where(
      and(
        eq(schema.drafts.send_status, "scheduled"),
        eq(schema.drafts.state, "draft"),
        lt(schema.drafts.send_at, now),
      ),
    );

  for (const draft of due) {
    // Claim it (avoid double-dispatch across ticks).
    const claimed = await db
      .update(schema.drafts)
      .set({ send_status: "sending" })
      .where(and(eq(schema.drafts.id, draft.id), eq(schema.drafts.send_status, "scheduled")))
      .returning({ id: schema.drafts.id });
    if (claimed.length === 0) continue;

    try {
      const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, draft.inbox_id)).limit(1))[0];
      if (!inbox) throw new Error("inbox not found");

      // Reply threading context.
      let inReplyTo: string | null = null;
      let references: string[] = [];
      let subject = draft.subject;
      if (draft.reply_to_message_id) {
        const orig = (await db.select().from(schema.messages).where(eq(schema.messages.id, draft.reply_to_message_id)).limit(1))[0];
        if (orig) {
          inReplyTo = orig.message_id_header;
          references = [...(orig.references ?? []), orig.message_id_header].filter(Boolean) as string[];
          if (!subject.toLowerCase().startsWith("re:")) subject = `Re: ${orig.subject}`;
        }
      }

      const { thread_id } = await resolveThread({
        inbox_id: inbox.id,
        org_id: inbox.org_id,
        subject,
        in_reply_to: inReplyTo,
        references,
        participants: [inbox.email_address, ...draft.to_addresses, ...draft.cc_addresses],
      });

      const text = draft.text_body ?? "";
      const html = draft.html_body ?? "";
      const msgId = `msg_${randomId().slice(0, 20)}`;
      await db.insert(schema.messages).values({
        id: msgId,
        org_id: inbox.org_id,
        thread_id,
        inbox_id: inbox.id,
        from_address: inbox.email_address,
        to_addresses: draft.to_addresses,
        cc_addresses: draft.cc_addresses,
        bcc_addresses: draft.bcc_addresses,
        subject,
        text_body: text,
        html_body: html,
        extracted_text: extractCleanText(text),
        extracted_html: extractCleanHtml(html),
        direction: "outbound",
        status: "queued",
        message_id_header: `<${randomId()}@myronai>`,
        in_reply_to: inReplyTo,
        references,
      });
      await touchThread(thread_id, text);
      await enqueue(QUEUES.outbound, { message_id: msgId }, { jobId: msgId });

      await db.update(schema.drafts).set({ state: "sent", send_status: "sent", decided_at: now }).where(eq(schema.drafts.id, draft.id));
      await enqueue(QUEUES.webhooks, { org_id: inbox.org_id, inbox_id: inbox.id, event: "draft.sent", payload: { draft_id: draft.id, message_id: msgId, scheduled: true } }).catch(() => {});
      await publishEvent(makeEvent("draft.sent", inbox.id, inbox.org_id, { draft_id: draft.id, message_id: msgId, scheduled: true })).catch(() => {});
      sent++;
      console.log(`[housekeeping] dispatched scheduled draft ${draft.id} → ${msgId}`);
    } catch (e) {
      failed++;
      await db.update(schema.drafts).set({ send_status: "failed" }).where(eq(schema.drafts.id, draft.id));
      console.error(`[housekeeping] scheduled draft ${draft.id} failed:`, e instanceof Error ? e.message : e);
    }
  }

  return { sent, failed };
}

/**
 * Sweep messages whose inbox has a non-null retention_days and whose created_at
 * is older than the threshold. Falls back to the org-wide default retention
 * (orgs.settings.retention.default_days) when the inbox has no policy.
 * Batched + best-effort: logs a count, never throws.
 */
async function sweepMessageRetention(): Promise<{ swept: number }> {
  const db = getDb();
  const now = new Date();
  let swept = 0;

  // 1. Per-inbox retention: inboxes with retention_days set.
  const inboxes = await db
    .select({ id: schema.inboxes.id, org_id: schema.inboxes.org_id, retention_days: schema.inboxes.retention_days })
    .from(schema.inboxes)
    .where(isNotNull(schema.inboxes.retention_days));

  for (const inbox of inboxes) {
    if (!inbox.retention_days) continue;
    const cutoff = new Date(now.getTime() - inbox.retention_days * 86_400_000);
    // Collect due thread ids first so we can reap object storage before cascade.
    const due = await db
      .select({ id: schema.threads.id })
      .from(schema.threads)
      .where(and(eq(schema.threads.inbox_id, inbox.id), lt(schema.threads.last_message_at, cutoff)));
    if (due.length > 0) {
      await reapThreadStorage(due.map((t) => t.id));
      const deleted = await db
        .delete(schema.threads)
        .where(and(eq(schema.threads.inbox_id, inbox.id), lt(schema.threads.last_message_at, cutoff)))
        .returning({ id: schema.threads.id });
      swept += deleted.length;
    }
  }

  // 2. Org-wide default retention: read orgs.settings.retention.default_days.
  const orgs = await db.select({ id: schema.orgs.id, settings: schema.orgs.settings }).from(schema.orgs);
  for (const org of orgs) {
    const settings = (org.settings ?? {}) as { retention?: { default_days?: number | null } };
    const defaultDays = settings.retention?.default_days;
    if (!defaultDays) continue;
    const cutoff = new Date(now.getTime() - defaultDays * 86_400_000);
    // Apply to inboxes that have NO per-inbox retention (so we don't double-apply).
    const orgInboxes = await db
      .select({ id: schema.inboxes.id })
      .from(schema.inboxes)
      .where(and(eq(schema.inboxes.org_id, org.id), isNull(schema.inboxes.retention_days)));
    for (const inbox of orgInboxes) {
      const due = await db
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .where(and(eq(schema.threads.inbox_id, inbox.id), lt(schema.threads.last_message_at, cutoff)));
      if (due.length > 0) {
        await reapThreadStorage(due.map((t) => t.id));
        const deleted = await db
          .delete(schema.threads)
          .where(and(eq(schema.threads.inbox_id, inbox.id), lt(schema.threads.last_message_at, cutoff)))
          .returning({ id: schema.threads.id });
        swept += deleted.length;
      }
    }
  }

  return { swept };
}

/** Best-effort: delete raw EML + attachment blobs for messages in the given threads. */
async function reapThreadStorage(threadIds: string[]): Promise<void> {
  if (threadIds.length === 0) return;
  try {
    const { getStore } = await import("@myronai/storage");
    const db = getDb();
    const msgs = await db
      .select({ id: schema.messages.id, raw_eml_ref: schema.messages.raw_eml_ref })
      .from(schema.messages)
      .where(inArray(schema.messages.thread_id, threadIds));
    const msgIds = msgs.map((m) => m.id);
    const atts =
      msgIds.length > 0
        ? await db
            .select({ storage_key: schema.attachments.storage_key })
            .from(schema.attachments)
            .where(inArray(schema.attachments.message_id, msgIds))
        : [];
    const store = getStore();
    const keys = [...msgs.map((m) => m.raw_eml_ref), ...atts.map((a) => a.storage_key)].filter(
      (k): k is string => typeof k === "string" && k.length > 0,
    );
    await Promise.all(keys.map((k) => store.delete(k).catch(() => {})));
  } catch (e) {
    console.warn("[housekeeping] storage reap failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Housekeeping worker. Runs on a recurring delay (every 60s) to:
 *   - Expire pending drafts whose expires_at has passed → state=expired,
 *     and mark their approval_requests as expired.
 *   - Fire the matching draft.expired event + webhook.
 *
 * Repeat jobs are added by the worker entry point.
 */
export function startHousekeepingWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    QUEUES.housekeeping,
    async () => {
      const db = getDb();
      const now = new Date();

      const expiredDrafts = await db
        .select()
        .from(schema.drafts)
        .where(
          and(
            eq(schema.drafts.state, "pending_approval"),
            lt(schema.drafts.expires_at, now),
          ),
        );

      for (const draft of expiredDrafts) {
        await db
          .update(schema.drafts)
          .set({ state: "expired", decided_at: now })
          .where(eq(schema.drafts.id, draft.id));

        await db
          .update(schema.approval_requests)
          .set({ status: "expired", decided_at: now })
          .where(
            and(
              eq(schema.approval_requests.draft_id, draft.id),
              eq(schema.approval_requests.status, "pending"),
            ),
          );

        const payload = { draft_id: draft.id, agent_id: draft.agent_id };
        const webhookData: WebhookJob = {
          org_id: draft.org_id,
          inbox_id: draft.inbox_id,
          event: "draft.expired",
          payload,
        };
        await enqueue(QUEUES.webhooks, webhookData);
        await publishEvent(makeEvent("draft.expired", draft.inbox_id, draft.org_id, payload));

        console.log(`[housekeeping] expired draft ${draft.id}`);
      }

      // Delete expired event_log rows based on org retention settings
      const eventResult = await cleanupExpiredEvents().catch((e) => {
        console.error("[housekeeping] event cleanup failed:", e);
        return { deleted: 0 };
      });
      if (eventResult.deleted > 0) {
        console.log(`[housekeeping] cleaned event_log for ${eventResult.deleted} org(s)`);
      }

      // Sweep messages older than their inbox/org retention policy.
      const retentionResult = await sweepMessageRetention().catch((e) => {
        console.error("[housekeeping] message retention sweep failed:", e);
        return { swept: 0 };
      });
      if (retentionResult.swept > 0) {
        console.log(`[housekeeping] deleted ${retentionResult.swept} expired thread(s) by retention policy`);
      }

      // Dispatch scheduled drafts whose send_at has arrived.
      const scheduledResult = await sweepScheduledDrafts().catch((e) => {
        console.error("[housekeeping] scheduled-draft sweep failed:", e);
        return { sent: 0, failed: 0 };
      });
      if (scheduledResult.sent > 0 || scheduledResult.failed > 0) {
        console.log(`[housekeeping] scheduled drafts: ${scheduledResult.sent} sent, ${scheduledResult.failed} failed`);
      }

      return {
        expired: expiredDrafts.length,
        events_cleaned: eventResult.deleted,
        retention_swept: retentionResult.swept,
        scheduled_sent: scheduledResult.sent,
      };
    },
    { connection },
  );
}
