import { Hono } from "hono";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES } from "@myronai/queue";
import { randomId, safeEqual } from "@myronai/config";
import { Errors } from "../lib/errors.js";

/**
 * Internal ingest endpoint.
 *
 * In production the SMTP daemon enqueues ingest jobs directly via Redis, so
 * this HTTP path is primarily for testing/manual injection: POST a raw RFC822
 * message and it will be stored + enqueued for the ingest worker.
 *
 * Protected by INGEST_TOKEN (shared secret between trusted internal callers).
 */
export const ingest = new Hono();

ingest.post("/internal/ingest", async (c) => {
  const provided = c.req.header("x-internal-token");
  const expected = process.env.INGEST_TOKEN;
  if (!expected || !provided || !safeEqual(provided, expected)) {
    throw Errors.unauthorized("Invalid internal token");
  }

  const raw = await c.req.text();
  const emlId = `inbound/${randomId()}.eml`;
  await getStore().put(emlId, Buffer.from(raw), "message/rfc822");

  // Quick-parse only the envelope-ish headers to route to recipient inboxes.
  const toMatch = raw.match(/^To:\s*(.+)$/im);
  const fromMatch = raw.match(/^From:\s*(.+)$/im);
  const recipients = toMatch ? [parseAddress(toMatch[1]!)] : [];
  const from = fromMatch ? parseAddress(fromMatch[1]!) : "unknown@unknown";

  if (recipients.length === 0) {
    return c.json({ status: "no_recipients" }, 400);
  }

  for (const to of recipients) {
    await enqueue(
      QUEUES.ingest,
      { raw_eml_ref: emlId, raw_eml_size: Buffer.byteLength(raw), from, to, recipients },
      { jobId: `${emlId}:${to}` },
    );
  }

  return c.json({ status: "queued", raw_eml_ref: emlId, recipients }, 202);
});

function parseAddress(header: string): string {
  // "Name" <addr@example.com> → addr@example.com
  const m = header.match(/<([^>]+)>/);
  if (m) return m[1]!.trim().toLowerCase();
  return header.trim().toLowerCase();
}
