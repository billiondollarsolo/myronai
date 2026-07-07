import { authenticate } from "mailauth";
import { verdictFromAuth, type Verdict, type AuthResults } from "@myronai/core";

/**
 * Classify an inbound message's authentication + spam status.
 *
 * - Authentication (SPF/DKIM/DMARC) via mailauth. A message is "unauthenticated"
 *   when neither SPF nor DKIM passes (mirrors AgentMail's failing-auth verdict).
 *   Localhost / private-IP senders are skipped (dev/test convenience) so
 *   loopback SMTP isn't flagged unless the sender domain explicitly fails.
 * - Spam via an optional Rspamd sidecar (RSPAMD_URL). No-op when unset.
 *
 * Never throws — on any error the verdict is clean (fail-open, like a permissive
 * mail gateway). Returns the verdict plus the auth results for storage.
 */
export async function classifyInbound(opts: {
  raw: Buffer;
  ip?: string;
  helo?: string;
  mailFrom: string;
}): Promise<{ verdict: Verdict; authResults: AuthResults }> {
  const authResults = await verifyAuth(opts).catch(() => ({} as AuthResults));
  const spam = await scanSpam(opts.raw).catch(() => false);
  return { verdict: verdictFromAuth(authResults, spam), authResults };
}

async function verifyAuth(opts: { raw: Buffer; ip?: string; helo?: string; mailFrom: string }): Promise<AuthResults> {
  // No usable public IP (missing or loopback/private, e.g. dev/test) → skip
  // authentication entirely. SPF is meaningless without the connecting IP, and
  // we don't want to flag ordinary loopback mail as unauthenticated.
  if (!opts.ip || isLocalIp(opts.ip)) return {};
  const res = await authenticate(opts.raw, {
    ip: opts.ip,
    helo: opts.helo,
    sender: opts.mailFrom,
    // Only need a resolver; mailauth uses the system DNS by default.
  });
  const r = res as { spf?: { status?: { result?: string } }; dkim?: { results?: { status?: { result?: string } }[] }; dmarc?: { status?: { result?: string } } };
  const dkimResult = r.dkim?.results?.find((x) => x.status?.result === "pass")?.status?.result
    ?? r.dkim?.results?.[0]?.status?.result;
  return {
    spf: r.spf?.status?.result,
    dkim: dkimResult,
    dmarc: r.dmarc?.status?.result,
  };
}

function isLocalIp(ip: string): boolean {
  return (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip.startsWith("::ffff:127.") ||
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  );
}

/** Optional Rspamd spam scan. Returns true if the message scores as spam. */
async function scanSpam(raw: Buffer): Promise<boolean> {
  const url = process.env.RSPAMD_URL;
  if (!url) return false;
  const res = await fetch(`${url.replace(/\/$/, "")}/checkv2`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: new Uint8Array(raw),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return false;
  const body = (await res.json()) as { action?: string };
  return body.action === "reject" || body.action === "add header" || body.action === "rewrite subject";
}
