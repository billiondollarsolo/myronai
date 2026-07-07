import { eq, sql } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { simpleParser } from "mailparser";
import { getDb, schema } from "@myronai/db";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES, type WebhookJob, type OutboundJob } from "@myronai/queue";
import { randomId } from "@myronai/config";
import { resolveThread, extractCleanText, extractCleanHtml, snippet, touchThread, publishEvent, makeEvent, recordUsage, resolveInbox, expandGroup, recordEvent, parseDmarcReport, evaluateList } from "@myronai/core";
import { classifyInbound } from "../lib/verdict.js";
import { extractAttachmentText } from "../lib/attachment-text.js";
import type { AddressObject } from "mailparser";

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
      const messageIdHeader = parsed.messageId ?? null;

      const { thread_id, created: threadCreated } = await resolveThread({
        inbox_id: inbox.id,
        org_id: inbox.org_id,
        subject,
        in_reply_to: inReplyTo,
        references,
        participants: [from, toAddress, ...addrList(parsed.cc)],
      });

      const id = `msg_${randomId().slice(0, 20)}`;
      const [created] = await db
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
        .returning();

      // Tag the thread with the verdict as a system label so list/search can
      // segregate it (excluded from default results unless include_* is set).
      if (verdict) {
        await db
          .update(schema.threads)
          .set({ labels: sql`(SELECT ARRAY(SELECT DISTINCT unnest(${schema.threads.labels} || ARRAY[${verdict}]::text[])))` })
          .where(eq(schema.threads.id, thread_id));
      }

      // Persist attachments. Each attachment is isolated in its own try/catch so
      // one bad attachment never fails the whole message ingest.
      if (parsed.attachments?.length) {
        for (const att of parsed.attachments) {
          try {
            // Sanitize the attacker-controlled filename before it becomes a
            // storage path: strip any directory components so a crafted name
            // like `../../../etc/cron.d/pwn` can't escape the storage root.
            const safeName = (att.filename ?? "attachment").replace(/^.*[\\/]/, "").replace(/^\.+/, "") || "attachment";
            const storageKey = `attachments/${id}/${safeName}`;
            await getStore().put(storageKey, att.content, att.contentType);
            // Extract searchable text from SAFE types only (text/plain, json,
            // csv, markdown) under a size cap; binary/unknown/oversized → null.
            const searchText = extractAttachmentText(att.contentType, att.content);
            await db.insert(schema.attachments).values({
              id: `att_${randomId().slice(0, 16)}`,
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

      // ── Thread events (G9): thread.created on new, thread.updated on activity ──
      const threadEventPayload = { thread_id, subject, message_id: id };
      const threadEvent = threadCreated ? "thread.created" : "thread.updated";
      const threadWebhook: WebhookJob = {
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        event: threadEvent,
        payload: threadEventPayload,
      };
      await enqueue(QUEUES.webhooks, threadWebhook).catch(() => {});
      await publishEvent(makeEvent(threadEvent, inbox.id, inbox.org_id, threadEventPayload)).catch(() => {});

      // Forwarding (if the inbox has forwarding_to configured)
      if (inbox.forwarding_to.length > 0) {
        // Re-envelope as an outbound message to each forward target.
        // We reuse the outbound queue; the outbound worker will send via the
        // inbox domain's provider.
        for (const fwd of inbox.forwarding_to) {
          const fwdMsg = await db
            .insert(schema.messages)
            .values({
              id: `msg_${randomId().slice(0, 20)}`,
              org_id: inbox.org_id,
              thread_id,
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
              message_id_header: `<${randomId()}@myronai>`,
            })
            .returning();
          const jobData: OutboundJob = { message_id: fwdMsg[0]!.id };
          await enqueue(QUEUES.outbound, jobData, { jobId: `fwd:${fwdMsg[0]!.id}` });
        }
      }

      // Fire webhook + WS event. Verdict messages use a sub-event
      // (message.received.spam|blocked|unauthenticated); clean mail uses
      // message.received.
      const receivedEvent = verdict ? `message.received.${verdict}` : "message.received";
      const webhookData: WebhookJob = {
        org_id: inbox.org_id,
        inbox_id: inbox.id,
        event: receivedEvent,
        payload: {
          message_id: id,
          thread_id,
          from,
          to: [toAddress],
          subject,
          verdict,
          snippet: snippet(text ?? html ?? "", 140),
        },
      };
      await enqueue(QUEUES.webhooks, webhookData);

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
        target_id: id,
        metadata: { from, subject, inbox: inbox.email_address },
      }).catch(() => {});

      // Generate an embedding for semantic search (no-op if no provider configured)
      await enqueue("embeddings" as never, { message_id: id }).catch(() => {});

      // Metering: count received messages for quota
      await recordUsage(inbox.org_id, "message_received").catch(() => {});

      // ── Group expansion: if this inbox is a group, forward copies to members ──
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

      console.log(`[ingest] stored ${id} for ${toAddress} (thread ${thread_id})`);
      return { status: "received", message_id: id, thread_id };
    },
    { connection, concurrency: 8 },
  );
}
