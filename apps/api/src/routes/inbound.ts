import { Hono } from "hono";
import { getStore } from "@myronai/storage";
import { enqueue, QUEUES } from "@myronai/queue";
import { randomId, safeEqual } from "@myronai/config";
import { Errors } from "../lib/errors.js";

/**
 * Cloudflare Email Routing inbound adapter (borrow #5).
 *
 * Cloudflare Email Routing has no self-hosted MTA / port 25: a small Worker
 * `email()` handler POSTs the raw RFC822 message here. This endpoint stores the
 * raw EML and enqueues a QUEUES.ingest job with the SAME payload the SMTP
 * receiver produces ({raw_eml_ref, raw_eml_size, from, to, recipients,
 * client_ip, helo}), so the entire existing ingest → verdict → threading
 * pipeline is reused unchanged.
 *
 * Auth: a shared bearer/header token (CLOUDFLARE_INBOUND_TOKEN). The Worker
 * sends it as `Authorization: Bearer <token>` (or `x-inbound-token`). We do NOT
 * trust the client's from/to beyond enqueuing — the ingest worker routes by
 * recipient against the domains table.
 *
 * See docs/deploy/cloudflare-inbound.md for the Worker + Email Routing setup.
 */
export const inbound = new Hono();

/**
 * Constant-time token check for the Cloudflare adapter. Pure + exported so it
 * can be unit-tested without Redis/storage. Accepts the token via the
 * `Authorization: Bearer <token>` header or the `x-inbound-token` header.
 *
 * Fails closed: if no expected token is configured, every request is rejected.
 */
export function checkToken(
  authHeader: string | undefined,
  inboundHeader: string | undefined,
  expected: string | undefined,
): boolean {
  if (!expected) return false;
  const bearer = authHeader?.replace(/^Bearer\s+/i, "").trim();
  const provided = bearer || inboundHeader?.trim();
  if (!provided) return false;
  return safeEqual(provided, expected);
}

/** "Name" <addr@example.com> → addr@example.com */
function parseAddress(header: string): string {
  const m = header.match(/<([^>]+)>/);
  if (m) return m[1]!.trim().toLowerCase();
  return header.trim().toLowerCase();
}

inbound.post("/internal/inbound/cloudflare", async (c) => {
  if (!checkToken(c.req.header("authorization"), c.req.header("x-inbound-token"), process.env.CLOUDFLARE_INBOUND_TOKEN)) {
    throw Errors.unauthorized("Invalid Cloudflare inbound token");
  }

  const raw = await c.req.text();
  if (!raw || raw.length === 0) {
    throw Errors.validation("Empty message body");
  }

  // Envelope from/to: prefer explicit query params supplied by the Worker
  // (Cloudflare exposes message.from / the routed address), fall back to a
  // quick header parse. These are only used to enqueue — the ingest worker
  // routes by recipient against the domains table, so we don't over-trust them.
  const toMatch = raw.match(/^To:\s*(.+)$/im);
  const fromMatch = raw.match(/^From:\s*(.+)$/im);
  const from = c.req.query("from")?.toLowerCase() || (fromMatch ? parseAddress(fromMatch[1]!) : "unknown@unknown");
  const to = c.req.query("to")?.toLowerCase() || (toMatch ? parseAddress(toMatch[1]!) : "");

  if (!to) {
    throw Errors.validation("No recipient (missing ?to= and no To: header)");
  }

  const emlId = `inbound/${randomId()}.eml`;
  await getStore().put(emlId, Buffer.from(raw), "message/rfc822");

  const clientIp = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  const safeJobId = `${emlId}__${to}`.replace(/[^a-zA-Z0-9_.@-]/g, "_");
  await enqueue(
    QUEUES.ingest,
    {
      raw_eml_ref: emlId,
      raw_eml_size: Buffer.byteLength(raw),
      from,
      to,
      recipients: [to],
      client_ip: clientIp,
      helo: "cloudflare.email",
    },
    { jobId: safeJobId },
  );

  return c.json({ status: "queued", raw_eml_ref: emlId, recipients: [to] }, 202);
});
