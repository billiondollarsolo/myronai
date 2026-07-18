import { authenticate } from "mailauth";
import { verdictFromAuth, reduceScans, type Verdict, type AuthResults, type ScanResult } from "@myronai/core";
import { getScanners } from "./scanners/registry.js";

/** Process-local counter of scanner rejections (observability for silent outages). */
let _scannerFailures = 0;
export function scannerFailureCount(): number {
  return _scannerFailures;
}

export function failClosedEnabled(): boolean {
  const v = process.env.SPAM_SCANNER_FAIL_CLOSED;
  return v === "1" || v === "true";
}

/**
 * Map a scanner throw to a ScanResult. Exported for unit tests.
 *
 * Emits a distinct, greppable structured signal so a scanner outage is not a
 * silent failure — operators can alert on the stable "[metric] scanner_failure"
 * prefix (log-based metric; no Prometheus stack needed) and the process-local
 * scannerFailureCount() reflects the running total.
 *
 * `rejectClass` marks a scanner whose failure is dangerous to fail-open (e.g. a
 * virus scanner): when SPAM_SCANNER_FAIL_CLOSED is on, its throw becomes a
 * reject instead of silently delivering unscanned mail. When omitted, it falls
 * back to the historical name match (clamav/virus) for back-compat.
 */
export function onScannerFailure(scannerName: string, failClosed: boolean, rejectClass?: boolean): ScanResult {
  _scannerFailures += 1;
  const isRejectClass = rejectClass ?? (scannerName === "clamav" || scannerName === "virus");
  // Distinct structured signal an operator can grep/alert on (stable prefix).
  console.warn(
    `[metric] scanner_failure scanner=${scannerName} reject_class=${isRejectClass} fail_closed=${failClosed} count=${_scannerFailures}`,
  );
  if (failClosed && isRejectClass) {
    return {
      verdict: "virus",
      action: "reject",
      scanner: scannerName,
      labels: ["scanner_failure_fail_closed"],
    };
  }
  return { verdict: null, scanner: scannerName };
}

/**
 * Classify an inbound message's authentication + spam status.
 *
 * - Authentication (SPF/DKIM/DMARC) via mailauth. A message is "unauthenticated"
 *   when neither SPF nor DKIM passes (mirrors AgentMail's failing-auth verdict).
 *   Localhost / private-IP senders are skipped (dev/test convenience) so
 *   loopback SMTP isn't flagged unless the sender domain explicitly fails.
 * - Spam/virus via the configured scanner chain (SPAM_SCANNERS). None by default.
 *
 * Default is fail-open (verdict null on scanner error). When
 * SPAM_SCANNER_FAIL_CLOSED=1, a reject-class scanner (e.g. clamav) that throws
 * yields action: 'reject' instead of silently delivering unscanned mail.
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
  const closed = failClosedEnabled();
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
          return onScannerFailure(s.name, closed, s.rejectClass);
        }),
    ),
  );
  const scan = reduceScans(scans);
  // Spam/virus takes precedence over auth; else fall back to the auth verdict.
  const verdict: Verdict =
    scan.verdict === "spam" || scan.verdict === "virus" ? "spam" : verdictFromAuth(authResults, false);
  const failClosedReject = scans.some(
    (s) => s.action === "reject" && s.labels?.includes("scanner_failure_fail_closed"),
  );
  const action = failClosedReject ? "reject" : scan.action;
  return { verdict, authResults, scans, action };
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
