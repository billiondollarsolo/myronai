import { authenticate } from "mailauth";
import { verdictFromAuth, reduceScans, type Verdict, type AuthResults, type ScanResult } from "@myronai/core";
import { getScanners } from "./scanners/registry.js";

/**
 * Classify an inbound message's authentication + spam status.
 *
 * - Authentication (SPF/DKIM/DMARC) via mailauth. A message is "unauthenticated"
 *   when neither SPF nor DKIM passes (mirrors AgentMail's failing-auth verdict).
 *   Localhost / private-IP senders are skipped (dev/test convenience) so
 *   loopback SMTP isn't flagged unless the sender domain explicitly fails.
 * - Spam/virus via the configured scanner chain (SPAM_SCANNERS). None by default.
 *
 * Never throws — on any error the verdict is clean (fail-open, like a permissive
 * mail gateway). Returns the verdict, the auth results, and per-scanner results.
 */
export async function classifyInbound(opts: {
  raw: Buffer;
  ip?: string;
  helo?: string;
  mailFrom: string;
  /** Parsed subject/body + org, forwarded to scanners that need message text (e.g. embedding). */
  subject?: string;
  text?: string | null;
  org_id?: string;
}): Promise<{ verdict: Verdict; authResults: AuthResults; scans: ScanResult[]; action?: "reject" | "flag" }> {
  const authResults = await verifyAuth(opts).catch(() => ({} as AuthResults));
  const scanners = getScanners();
  const scans = await Promise.all(
    scanners.map((s) =>
      s
        .scan({
          raw: opts.raw,
          from: opts.mailFrom,
          ip: opts.ip,
          helo: opts.helo,
          subject: opts.subject,
          text: opts.text,
          org_id: opts.org_id,
        })
        .catch((e): ScanResult => {
          console.error(`[scanners] ${s.name} failed:`, e instanceof Error ? e.message : e);
          return { verdict: null, scanner: s.name };
        }),
    ),
  );
  const scan = reduceScans(scans);
  // Spam/virus takes precedence over auth; else fall back to the auth verdict.
  // (No virus scanner is wired yet; a virus result maps to "spam" for storage
  // since the messages verdict enum has no "virus" value — Phase 2 adds it.)
  const verdict: Verdict =
    scan.verdict === "spam" || scan.verdict === "virus" ? "spam" : verdictFromAuth(authResults, false);
  return { verdict, authResults, scans, action: scan.action };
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
