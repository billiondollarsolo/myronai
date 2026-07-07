import { readFileSync } from "node:fs";
import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import { and, eq } from "drizzle-orm";
import { env, randomId, hashString } from "@myronai/config";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES, type IngestJob } from "@myronai/queue";
import { db, schema } from "@myronai/db";

/** Authenticated-submission session context, set by onAuth. */
interface SubmitAuth {
  apiKey: string;
  inboxId: string;
  inboxEmail: string;
}

/**
 * MyronAI inbound SMTP daemon.
 *
 * Accepts mail on SMTP_PORT (default 2525 for unprivileged local dev; 25 in
 * prod). For each accepted message:
 *   1. Streams the raw RFC822 to object storage under `inbound/<id>.eml`.
 *   2. Enqueues an `ingest` job (the worker parses + persists + threads it).
 *
 * We accept by default and let the worker drop mail for unknown inboxes — this
 * keeps the SMTP path fast and non-blocking. Allow/block lists are enforced
 * at ingest time where we know the destination inbox.
 */

const MAX_MESSAGE_BYTES = 30 * 1024 * 1024; // 30MB cap (mirrors AgentMail)

// Optional direct STARTTLS: enabled when both cert + key paths are configured.
// Otherwise TLS is terminated by a reverse proxy and STARTTLS is disabled.
const tlsCert = env().SMTP_TLS_CERT_PATH;
const tlsKey = env().SMTP_TLS_KEY_PATH;
const tls = tlsCert && tlsKey ? { key: readFileSync(tlsKey), cert: readFileSync(tlsCert) } : null;

const server = new SMTPServer({
  authOptional: true,
  // Allow AUTH without TLS when STARTTLS isn't configured (dev). In prod set
  // SMTP_TLS_* so AUTH only happens post-STARTTLS.
  allowInsecureAuth: !tls,
  banner: "MyronAI inbound ESMTP ready",
  size: MAX_MESSAGE_BYTES,
  maxClients: env().SMTP_MAX_CONNECTIONS,
  ...(tls ? { key: tls.key, cert: tls.cert } : { disabledCommands: ["STARTTLS"] }),

  // Authenticated submission (port 587 style): username = inbox email address,
  // password = MyronAI API key. Validates the key and inbox access, then marks
  // the session so onData routes the message OUTBOUND through the API send path
  // (approval policies + directional lists still apply).
  async onAuth(auth, _session, callback) {
    try {
      const email = (auth.username ?? "").toLowerCase();
      const apiKey = auth.password ?? "";
      if (!email || !apiKey) return callback(new Error("Invalid credentials"));

      const keyRows = await db
        .select()
        .from(schema.api_keys)
        .where(eq(schema.api_keys.key_hash, hashString(apiKey)))
        .limit(1);
      const key = keyRows[0];
      if (!key || key.revoked_at) return callback(new Error("Invalid API key"));

      const inboxRows = await db
        .select({ id: schema.inboxes.id, email_address: schema.inboxes.email_address, org_id: schema.inboxes.org_id, pod_id: schema.inboxes.pod_id })
        .from(schema.inboxes)
        .where(and(eq(schema.inboxes.email_address, email), eq(schema.inboxes.org_id, key.org_id)))
        .limit(1);
      const inbox = inboxRows[0];
      if (!inbox) return callback(new Error("Unknown mailbox for this key"));
      // Pod isolation: a pod-scoped key can only submit as an inbox in its pod.
      if (key.pod_id != null && inbox.pod_id !== key.pod_id) {
        return callback(new Error("Key not permitted for this mailbox (different pod)"));
      }
      // Respect per-key inbox restrictions.
      if (key.inbox_ids && key.inbox_ids.length > 0 && !key.inbox_ids.includes(inbox.id)) {
        return callback(new Error("Key not permitted for this mailbox"));
      }

      const user: SubmitAuth = { apiKey, inboxId: inbox.id, inboxEmail: inbox.email_address };
      callback(null, { user: user as unknown as string });
    } catch (err) {
      callback(err as Error);
    }
  },

  // Accept all recipients; routing decided at ingest (or send, for submission).
  onRcptTo(address, _session, callback) {
    const domain = address.address.split("@")[1]?.toLowerCase();
    if (!domain) {
      return callback(new Error("Invalid recipient address"));
    }
    callback();
  },

  onData(stream, session, callback) {
    const chunks: Buffer[] = [];
    let total = 0;
    let tooLarge = false;

    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_MESSAGE_BYTES) {
        tooLarge = true;
        stream.destroy();
        return;
      }
      chunks.push(chunk);
    });

    stream.on("end", async () => {
      if (tooLarge) {
        return callback(new Error("Message exceeds maximum allowed size"));
      }
      const raw = Buffer.concat(chunks);
      const mailFrom = session.envelope.mailFrom;
      const fromAddress = mailFrom ? mailFrom.address : "unknown@unknown";
      const recipients = session.envelope.rcptTo.map((r) => r.address);

      // ── Authenticated submission → send OUTBOUND via the API send path ──
      const submitAuth = session.user as unknown as SubmitAuth | undefined;
      if (submitAuth?.apiKey) {
        try {
          const parsed = await simpleParser(raw);
          const addrs = (a: typeof parsed.to) =>
            (a ? (Array.isArray(a) ? a : [a]) : []).flatMap((x) => x.value.map((v) => v.address ?? "")).filter(Boolean);
          const to = addrs(parsed.to);
          if (to.length === 0) return callback(new Error("No recipients"));
          const res = await fetch(`${env().API_URL}/v1/inboxes/${submitAuth.inboxId}/messages`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${submitAuth.apiKey}` },
            body: JSON.stringify({
              to,
              cc: addrs(parsed.cc),
              bcc: addrs(parsed.bcc),
              subject: parsed.subject || "(no subject)",
              text: parsed.text ?? undefined,
              html: parsed.html || undefined,
            }),
          });
          if (!res.ok) {
            const body = await res.text().catch(() => "");
            return callback(new Error(`Submission rejected: ${res.status} ${body.slice(0, 200)}`));
          }
          console.log(`[smtp] submitted from ${submitAuth.inboxEmail} to ${to.join(",")}`);
          return callback();
        } catch (err) {
          console.error("[smtp] submission failed", err);
          return callback(err as Error);
        }
      }

      try {
        // Store the raw EML once
        const emlId = `inbound/${randomId()}.eml`;
        await getStore().put(emlId, raw, "message/rfc822");

        // Enqueue one ingest job per recipient inbox (the worker de-dupes
        // by routing each recipient to its own inbox).
        const clientIp = session.remoteAddress;
        const helo = session.hostNameAppearsAs ?? session.clientHostname;
        for (const to of recipients) {
          const job: IngestJob = { raw_eml_ref: emlId, raw_eml_size: raw.length };
          // BullMQ jobIds can't contain ':' — sanitize to a safe key.
          const safeJobId = `${emlId}__${to}`.replace(/[^a-zA-Z0-9_.@-]/g, "_");
          await enqueue(QUEUES.ingest, { ...job, from: fromAddress, to, recipients, client_ip: clientIp, helo }, {
            jobId: safeJobId,
          });
        }
        console.log(`[smtp] accepted ${raw.length}B from=${fromAddress} to=${recipients.join(",")} -> ${emlId}`);
        callback();
      } catch (err) {
        console.error("[smtp] ingest enqueue failed", err);
        callback(err as Error);
      }
    });

    stream.on("error", (err) => callback(err));
  },
});

const port = env().SMTP_PORT;
const host = env().SMTP_HOST;

server.listen(port, host, () => {
  console.log(`▲ MyronAI SMTP inbound listening on ${host}:${port}`);
  console.log(`  (max message size: ${MAX_MESSAGE_BYTES / 1024 / 1024}MB)`);
});

const shutdown = (signal: string) => {
  console.log(`\n${signal} received, closing SMTP server…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
