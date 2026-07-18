import { and, eq, sql } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { simpleParser } from "mailparser";
import { getDb, schema } from "@myronai/db";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES, type WebhookJob, type OutboundJob } from "@myronai/queue";
import { hashString, randomId } from "@myronai/config";
import { resolveThread, extractCleanText, extractCleanHtml, snippet, touchThread, publishEvent, makeEvent, recordUsage, resolveInbox, expandGroup, recordEvent, parseDmarcReport, evaluateList } from "@myronai/core";
import { classifyInbound } from "../lib/verdict.js";
import { extractAttachmentText } from "../lib/attachment-text.js";
import type { AddressObject } from "mailparser";
import { syntheticMessageId, needsSideEffects } from "./ingest-dedup.js";

/** Normalize mailparser's AddressObject | AddressObject[] into plain address strings. */
function addrList(input: AddressObject | AddressObject[] | undefined): string[] {
  if (!input) return [];
  const arr = Array.isArray(input) ? input : [input];
  return arr.flatMap((a) => a.value?.map((v) => v.address ?? "") ?? []).filter(Boolean);
}


/**
 * DMARC aggregate (rua) reports are mailed to the domain's rua= address as a
 * gzip-compressed XML attachment. Detect such messages and persist the parsed
 * report to the dmarc_reports table. Returns true if the message was consumed
 * as a DMARC report (so the caller can skip normal inbox routing).
 *
 * Detection heuristics (any one):
 *   - A recipient local-part is "dmarc" / "dmarc_rua" / "rua" (conventional RUA addresses)
 *   - The message has an attachment whose filename looks like a DMARC report
 *     (<reporter>!<domain>!<begin>!<end>.xml.gz) OR content-type is a gzipped/xml DMARC payload
 *   - The attachment parses successfully as a DMARC aggregate report
 */
async function tryIngestDmarcReport(
  db: ReturnType<typeof getDb>,
  orgId: string,
  parsed: Awaited<ReturnType<typeof simpleParser>>,
  recipientAddresses: string[],
  rawEmlRef: string,
): Promise<boolean> {
  const attachments = parsed.attachments ?? [];
  if (attachments.length === 0) return false;

  // Heuristic 1: recipient looks like an RUA address.
  const isRuaRecipient = recipientAddresses.some((a) => {
    const local = a.split("@")[0]?.toLowerCase();
    return local === "dmarc" || local === "dmarc_rua" || local === "rua" || local === "dmarc-reports";
  });

  // Heuristic 2: an attachment filename/content-type resembles a DMARC report.
  const reportAttachment = attachments.find((a) => {
    const name = (a.filename ?? "").toLowerCase();
    const ct = (a.contentType ?? "").toLowerCase();
    return (
      /dmarc/.test(name) ||
      /\.xml\.gz$/.test(name) ||
      /\.xml$/.test(name) ||
      ct === "application/gzip" ||
      ct === "application/x-gzip" ||
      (ct === "application/xml" && /gzip|dmarc/i.test(a.filename ?? ""))
    );
  });

  // If neither heuristic fires, this isn't a DMARC report.
  if (!isRuaRecipient && !reportAttachment) return false;

  // Try to parse each candidate attachment; stop at the first success.
  for (const att of attachments) {
    const report = parseDmarcReport(att.content);
    if (!report) continue;

    // Derive the reported domain from policy_published if present, else the recipient domain.
    const reportedDomain =
      (report.policy_published?.domain as string | undefined) ??
      recipientAddresses[0]?.split("@")[1] ??
      "unknown";

    // Store the raw EML ref so the original report is retrievable.
    await db.insert(schema.dmarc_reports).values({
      id: `dmarc_${randomId().slice(0, 18)}`,
      org_id: orgId,
      domain: reportedDomain,
      reporting_org: report.reporting_org ?? null,
      report_id: report.report_id ?? null,
      begin_date: report.begin_date,
      end_date: report.end_date,
      policy_published: report.policy_published,
      total_messages: report.total_messages,
      passed_spf: report.passed_spf,
      passed_dkim: report.passed_dkim,
      failed: report.failed,
      records: report.records,
      raw_xml_ref: rawEmlRef,
    });
    console.log(
      `[ingest] stored DMARC report for ${reportedDomain} from ${report.reporting_org ?? "?"} ` +
        `(${report.total_messages} msgs, ${report.failed} failed)`,
    );
    return true;
  }

  // Looked like a DMARC report but didn't parse — let it fall through to normal routing.
  return false;
}

/**
 * Inbound ingest worker. Consumes `ingest` jobs enqueued by the SMTP daemon.
 *
 * For each job:
 *   1. Load the stored raw EML.
 *   2. Parse MIME (headers, text/html, attachments).
 *   3. Resolve destination inbox by address; apply allow/block lists.
 *   4. Resolve/create a thread (by In-Reply-To / References / normalized subject).
 *   5. Persist the message + attachments.
 *   6. Enqueue forwarding, webhook, and WS events.
 *
 * Job payload (set by smtp-inbound): { raw_eml_ref, from, to, recipients, raw_eml_size }
 */
export function startIngestWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    QUEUES.ingest,
    async (job: Job) => {
      const db = getDb();
      const { raw_eml_ref, from, to, recipients = [], client_ip, helo } = job.data as {
        raw_eml_ref: string;
        from: string;
        to: string;
        recipients: string[];
        client_ip?: string;
        helo?: string;
      };

      const buf = await getStore().get(raw_eml_ref);
      const parsed = await simpleParser(Buffer.from(buf));

      const toAddress = (addrList(parsed.to)[0] ?? to).toLowerCase();
      const allRecipients = [toAddress, ...recipients.filter((r) => r !== toAddress).map((r) => r.toLowerCase())];

      // ── DMARC aggregate (rua) report detection ──
      // These arrive as gzipped-XML attachments at the rua= address. Resolve the
      // org from the recipient domain via resolveInbox (the dmarc address must
      // route to a mailbox in our system, or be the catch-all). If the message
      // is consumed as a DMARC report, skip normal inbox routing.
      try {
        const { inbox: dmarcInbox } = await resolveInbox(toAddress);
        if (dmarcInbox) {
          const consumed = await tryIngestDmarcReport(db, dmarcInbox.org_id, parsed, allRecipients, raw_eml_ref);
          if (consumed) {
            return { status: "dmarc_report" };
          }
        }
      } catch (e) {
        console.error("[ingest] DMARC report detection failed:", e instanceof Error ? e.message : e);
      }

      // ── Routing resolver: primary → alias → catch-all ──
      const { inbox: resolvedInbox, matchedVia } = await resolveInbox(toAddress);
      if (!resolvedInbox) {
        console.warn(`[ingest] no inbox for ${toAddress}; discarding`);
        return { status: "no_inbox" };
      }
      const inbox = resolvedInbox;
      console.log(`[ingest] routed ${toAddress} → ${inbox.email_address} via ${matchedVia}`);

      // Allow / block lists (enforced here, not at SMTP, so we know the inbox).
      // Legacy per-inbox arrays first, then the directional list_entries table.
      // Blocked mail is STORED with a 'blocked' verdict (segregated), not dropped.
      const senderDomain = from.split("@")[1]?.toLowerCase();
      const legacyBlocked =
        inbox.block_list.includes(from.toLowerCase()) ||
        inbox.block_list.includes(senderDomain ?? "__none__");
      const legacyNotAllowed =
        inbox.allow_list.length > 0 &&
        !inbox.allow_list.includes(from.toLowerCase()) &&
        !inbox.allow_list.includes(senderDomain ?? "__none__");
      const listDecision = await evaluateList({
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        direction: "receive",
        addresses: [from],
      }).catch(() => ({ blocked: [] as string[], notAllowed: [] as string[] }));
      const isBlocked = legacyBlocked || legacyNotAllowed || listDecision.blocked.length > 0 || listDecision.notAllowed.length > 0;

      // Compute the inbound verdict: blocked > virus(reject) > spam > unauthenticated > clean.
      let verdict: "spam" | "blocked" | "unauthenticated" | null = null;
      let authResults: { spf?: string; dkim?: string; dmarc?: string } | null = null;
      let scanAction: "reject" | "flag" | undefined;
      let scans: import("@myronai/core").ScanResult[] = [];
      if (isBlocked) {
        verdict = "blocked";
      } else {
        const classified = await classifyInbound({
          raw: Buffer.from(buf),
          ip: client_ip,
          helo,
          mailFrom: from,
          subject: parsed.subject,
          // Plaintext only — must match the stored centroid recipe (embeddings
          // worker embeds extracted_text/text_body, both derived from parsed.text).
          // An HTML fallback here would embed raw markup, making the query vector
          // incomparable to the stored centroids for HTML-only mail.
          text: parsed.text ?? null,
          org_id: inbox.org_id,
        })
          .catch(() => ({
            verdict: null as "spam" | "unauthenticated" | null,
            authResults: {},
            scans: [] as import("@myronai/core").ScanResult[],
            action: undefined as "reject" | "flag" | undefined,
          }));
        verdict = classified.verdict;
        authResults = classified.authResults;
        scanAction = classified.action;
        scans = classified.scans;
      }

      // Persist only meaningful per-scanner results (a verdict or labels) for
      // why-flagged observability; clean nulls are dropped so most mail stays null.
      const scannerResults = scans.filter((s) => s.verdict != null || (s.labels?.length ?? 0) > 0);

      // A virus (or any reject-action scanner) is dropped WITHOUT storing — never
      // persist known-malicious mail. Emit a rejected event for visibility.
      if (scanAction === "reject") {
        const rejPayload = { from, to: [toAddress], subject: parsed.subject ?? "(no subject)", verdict: "virus" };
        console.warn(`[ingest] rejected malicious mail to ${toAddress} from ${from}`);
        const rejWebhook: WebhookJob = {
          org_id: inbox.org_id,
          inbox_id: inbox.id,
          event: "message.received.rejected",
          payload: rejPayload,
        };
        await enqueue(QUEUES.webhooks, rejWebhook).catch(() => {});
        await publishEvent(
          makeEvent("message.received.rejected" as "message.received", inbox.id, inbox.org_id, rejPayload),
        ).catch(() => {});
        await recordUsage(inbox.org_id, "message_received").catch(() => {});
        return { status: "rejected" };
      }

      const subject = parsed.subject ?? "(no subject)";
      const text = parsed.text ?? null;
      const html = parsed.html || null;
      const inReplyTo = parsed.inReplyTo ?? null;
      const references: string[] = parsed.references
        ? Array.isArray(parsed.references)
          ? parsed.references
          : [parsed.references]
        : [];
      // Headerless mail has no Message-ID, so the dedup index (which requires a
      // non-empty header) could not catch its redeliveries. Synthesize a stable,
      // deterministic id from the raw EML (byte-identical across retries) so
      // headerless mail is de-duped too. Never null.
      const messageIdHeader =
        parsed.messageId ??
        syntheticMessageId({
          raw: Buffer.from(buf),
          from,
          subject: parsed.subject,
          date: parsed.date,
          body: parsed.text ?? (parsed.html || null),
        });

      const { thread_id, created: threadCreated } = await resolveThread({
        inbox_id: inbox.id,
        org_id: inbox.org_id,
        subject,
        in_reply_to: inReplyTo,
        references,
        participants: [from, toAddress, ...addrList(parsed.cc)],
      });

      const id = `msg_${randomId().slice(0, 20)}`;
      const inserted = await db
        .insert(schema.messages)
        .values({
          id,
          org_id: inbox.org_id,
          thread_id,
          inbox_id: inbox.id,
          from_address: from,
          to_addresses: [toAddress, ...recipients.filter((r) => r !== toAddress)],
          cc_addresses: addrList(parsed.cc),
          subject,
          text_body: text,
          html_body: html,
          extracted_text: extractCleanText(text),
          extracted_html: extractCleanHtml(html),
          raw_eml_ref,
          direction: "inbound",
          status: "received",
          message_id_header: messageIdHeader,
          in_reply_to: inReplyTo,
          references,
          verdict,
          auth_results: authResults,
          scanner_results: scannerResults.length ? scannerResults : null,
          headers: Object.fromEntries(
            parsed.headers ? [...parsed.headers.keys()].map((k) => [k, parsed.headers?.get(k) ?? ""]) : [],
          ) as Record<string, string>,
        })
        .onConflictDoNothing()
        .returning();
      // ── At-least-once side-effect latch ──────────────────────────────────
      // The dedup index (inbox_id, message_id_header, direction) makes the insert
      // a no-op on redelivery. But forwards / webhooks / metering run AFTER this
      // commit, so a crash in between would lose them forever if we just returned
      // "duplicate". Instead, on conflict we load the existing row and — when its
      // side_effects_done latch is still false — re-run the (idempotent) downstream
      // against the ORIGINAL row before marking it done.
      const created = inserted[0];
      // The row + thread + verdict the downstream operates on. For a fresh insert
      // these are this attempt's values; on recovery they come from the pre-existing
      // row (whose id differs from this attempt's freshly-generated `id`).
      let targetMessageId = id;
      let targetThreadId = thread_id;
      let effectiveVerdict = verdict;
      if (!created) {
        const existing = (
          await db
            .select({
              id: schema.messages.id,
              thread_id: schema.messages.thread_id,
              verdict: schema.messages.verdict,
              side_effects_done: schema.messages.side_effects_done,
            })
            .from(schema.messages)
            .where(
              and(
                eq(schema.messages.inbox_id, inbox.id),
                eq(schema.messages.message_id_header, messageIdHeader),
                eq(schema.messages.direction, "inbound"),
              ),
            )
            .limit(1)
        )[0];
        // Already fully processed (or unlocatable) → truly a duplicate; stop here.
        if (!existing || !needsSideEffects(existing)) {
          return { status: "duplicate", message_id_header: messageIdHeader };
        }
        // Recover the lost downstream for the original row. Skip the first-time-only
        // writes below (verdict label, attachments, touchThread) — those belong to
        // the original insert; re-running only the idempotent downstream.
        targetMessageId = existing.id;
        targetThreadId = existing.thread_id;
        effectiveVerdict = existing.verdict;
      }

      // Tag the thread with the verdict as a system label so list/search can
      // segregate it (excluded from default results unless include_* is set).
      // First-time-only: the original insert already did this on the recovery path.
      if (created && verdict) {
        await db
          .update(schema.threads)
          .set({ labels: sql`(SELECT ARRAY(SELECT DISTINCT unnest(${schema.threads.labels} || ARRAY[${verdict}]::text[])))` })
          .where(eq(schema.threads.id, thread_id));
      }

      // First-time-only persistence (attachments + thread touch). On the recovery
      // path these already ran with the original insert, so re-doing them would
      // duplicate blobs / rows — guard on `created`.
      if (created) {
        // Persist attachments. Each attachment is isolated in its own try/catch so
        // one bad attachment never fails the whole message ingest.
        if (parsed.attachments?.length) {
          for (const att of parsed.attachments) {
            try {
              // Sanitize the attacker-controlled filename before it becomes a
              // storage path: strip any directory components so a crafted name
              // like `../../../etc/cron.d/pwn` can't escape the storage root.
              const safeName = (att.filename ?? "attachment").replace(/^.*[\\/]/, "").replace(/^\.+/, "") || "attachment";
              // Include attachment id in the key so same-named/unnamed parts
              // never overwrite each other in object storage.
              const attId = `att_${randomId().slice(0, 16)}`;
              const storageKey = `attachments/${id}/${attId}/${safeName}`;
              await getStore().put(storageKey, att.content, att.contentType);
              // Extract searchable text from SAFE types only (text/plain, json,
              // csv, markdown) under a size cap; binary/unknown/oversized → null.
              const searchText = extractAttachmentText(att.contentType, att.content);
              await db.insert(schema.attachments).values({
                id: attId,
                message_id: id,
                filename: att.filename ?? "attachment",
                content_type: att.contentType ?? "application/octet-stream",
                size: att.size,
                storage_key: storageKey,
                cid: att.cid ?? null,
                search_text: searchText,
              });
            } catch (e) {
              console.error(
                `[ingest] attachment persist failed for ${id} (${att.filename ?? "?"}):`,
                e instanceof Error ? e.message : e,
              );
            }
          }
        }

        await touchThread(thread_id, text);
      }

      // ── Downstream side-effects (at-least-once) ─────────────────────────────
      // Everything below runs on BOTH the fresh-insert path and the recovery
      // path, so each step is made idempotent (deterministic ids / jobIds / stable
      // event_ids) — re-running after a crash must never double-forward or
      // double-deliver. All ids key off `targetMessageId` (the original row's id).

      // ── Thread events (G9): thread.created on new, thread.updated on activity ──
      const threadEventPayload = { thread_id: targetThreadId, subject, message_id: targetMessageId };
      const threadEvent = threadCreated ? "thread.created" : "thread.updated";
      const threadWebhook: WebhookJob = {
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        event: threadEvent,
        payload: threadEventPayload,
        // Stable event_id → the fan-out's per-subscriber jobId is stable too, so a
        // re-run de-dupes at BullMQ instead of re-delivering.
        event_id: `evt_thread_${targetMessageId}`,
      };
      await enqueue(QUEUES.webhooks, threadWebhook, { jobId: `ingest-thread:${targetMessageId}` }).catch(() => {});
      await publishEvent(makeEvent(threadEvent, inbox.id, inbox.org_id, threadEventPayload)).catch(() => {});

      // Forwarding (if the inbox has forwarding_to configured)
      if (inbox.forwarding_to.length > 0) {
        // Re-envelope as an outbound message to each forward target. We reuse the
        // outbound queue; the outbound worker sends via the inbox domain's provider.
        for (let ti = 0; ti < inbox.forwarding_to.length; ti++) {
          const fwd = inbox.forwarding_to[ti]!;
          // Deterministic id keyed to (source message, target index): a retry
          // re-inserts the SAME row (onConflictDoNothing → no-op) and enqueues the
          // SAME jobId, so the provider is asked to send exactly once — never twice.
          const fwdId = `msg_fwd_${targetMessageId}_${ti}`;
          await db
            .insert(schema.messages)
            .values({
              id: fwdId,
              org_id: inbox.org_id,
              thread_id: targetThreadId,
              inbox_id: inbox.id,
              from_address: inbox.email_address,
              to_addresses: [fwd],
              subject: `Fwd: ${subject}`,
              text_body: text,
              html_body: html,
              extracted_text: text,
              extracted_html: html,
              direction: "outbound",
              status: "queued",
              message_id_header: `<fwd-${targetMessageId}-${ti}@myronai>`,
            })
            .onConflictDoNothing();
          const jobData: OutboundJob = { message_id: fwdId };
          await enqueue(QUEUES.outbound, jobData, { jobId: `fwd:${fwdId}` });
        }
      }

      // Fire webhook + WS event. Verdict messages use a sub-event
      // (message.received.spam|blocked|unauthenticated); clean mail uses
      // message.received.
      const receivedEvent = effectiveVerdict ? `message.received.${effectiveVerdict}` : "message.received";
      const webhookData: WebhookJob = {
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        event: receivedEvent,
        payload: {
          message_id: targetMessageId,
          thread_id: targetThreadId,
          from,
          to: [toAddress],
          subject,
          verdict: effectiveVerdict,
          snippet: snippet(text ?? html ?? "", 140),
        },
        event_id: `evt_recv_${targetMessageId}`,
      };
      await enqueue(QUEUES.webhooks, webhookData, { jobId: `ingest-recv:${targetMessageId}` });

      await publishEvent(
        makeEvent(receivedEvent as "message.received", inbox.id, inbox.org_id, webhookData.payload),
      );

      // High-volume event log (opt-in via org settings)
      await recordEvent({
        org_id: inbox.org_id,
        category: "message",
        event_type: "message.received",
        actor_type: "system",
        target_type: "message",
        target_id: targetMessageId,
        metadata: { from, subject, inbox: inbox.email_address },
      }).catch(() => {});

      // Generate an embedding for semantic search (no-op if no provider configured).
      // Deterministic jobId so a recovery re-run coalesces into the same job.
      await enqueue("embeddings" as never, { message_id: targetMessageId }, { jobId: `embed:${targetMessageId}` }).catch(
        () => {},
      );

      // Metering: count received messages for quota. NOTE: recordUsage ids embed a
      // timestamp+random suffix, so it is NOT idempotent. On the rare recovery path
      // this may double-count one received message — an accepted trade per the audit
      // (a metering over-count is tolerable; double-forwarding is not, which the
      // deterministic forward ids above prevent).
      await recordUsage(inbox.org_id, "message_received").catch(() => {});

      // ── Group expansion: if this inbox is a group, forward copies to members ──
      // Idempotent by construction: member copies carry the source message_id_header,
      // so the (inbox_id, message_id_header, direction) unique index rejects a
      // re-run's duplicate inserts (caught below) — no double member-copies.
      if (inbox.type === "group") {
        const { forwarded } = await expandGroup(inbox, inbox.org_id, {
          from,
          subject,
          text,
          html,
          messageId: messageIdHeader,
        }).catch((e) => {
          console.error(`[ingest] group expansion failed:`, e);
          return { forwarded: 0 };
        });
        if (forwarded > 0) {
          console.log(`[ingest] group ${inbox.group_id}: forwarded to ${forwarded} members`);
        }
      }

      // Latch the side-effects as complete. A later retry that finds this row will
      // now see side_effects_done=true and short-circuit as a true duplicate.
      await db
        .update(schema.messages)
        .set({ side_effects_done: true })
        .where(eq(schema.messages.id, targetMessageId));

      console.log(
        `[ingest] ${created ? "stored" : "recovered side-effects for"} ${targetMessageId} for ${toAddress} ` +
          `(thread ${targetThreadId})`,
      );
      return {
        status: created ? "received" : "duplicate_recovered",
        message_id: targetMessageId,
        thread_id: targetThreadId,
      };
    },
    { connection, concurrency: 8 },
  );
}
