export type Verdict = "spam" | "unauthenticated" | null;

export interface AuthResults {
  spf?: string;
  dkim?: string;
  dmarc?: string;
}

/**
 * Pure inbound-verdict decision.
 *
 * "unauthenticated" requires an EXPLICIT auth failure (SPF fail/softfail or DKIM
 * fail) with nothing passing — merely-absent auth (result "none", e.g. dev
 * loopback with no IP) is NOT flagged, so ordinary mail isn't segregated.
 * A spam-scan hit takes precedence.
 */
export function verdictFromAuth(auth: AuthResults, spam: boolean): Verdict {
  if (spam) return "spam";
  const spfPass = auth.spf === "pass";
  const dkimPass = auth.dkim === "pass";
  const spfFail = auth.spf === "fail" || auth.spf === "softfail";
  const dkimFail = auth.dkim === "fail";
  if ((spfFail || dkimFail) && !spfPass && !dkimPass) return "unauthenticated";
  return null;
}

/** One scanner's result for a message. See apps/worker's Scanner interface. */
export interface ScanResult {
  /** The strongest signal this scanner produced, or null when clean. */
  verdict: "spam" | "virus" | null;
  /** Scanner-provided confidence/score, when available (higher = worse). */
  score?: number;
  /** "reject" = never deliver (virus); "flag" = segregate (spam). */
  action?: "reject" | "flag";
  /** Human-readable signals for explainability, e.g. ["GTUBE","BAYES_SPAM"]. */
  labels?: string[];
  /** Which scanner produced this. */
  scanner: string;
}

export interface ScanSummary {
  verdict: "spam" | "virus" | null;
  action?: "reject" | "flag";
  score?: number;
  labels: string[];
}

/**
 * Reduce independent scanner results to one decision. A virus always wins
 * (reject); otherwise the highest-scoring spam hit wins. Labels are unioned
 * across all hits for explainability. Pure — no I/O, so it's unit-testable.
 */
export function reduceScans(results: ScanResult[]): ScanSummary {
  const hits = results.filter((r) => r.verdict);
  const virus = hits.find((r) => r.verdict === "virus");
  const chosen = virus ?? [...hits].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  return {
    verdict: chosen?.verdict ?? null,
    action: virus ? "reject" : chosen?.action,
    score: chosen?.score,
    labels: hits.flatMap((r) => r.labels ?? []),
  };
}

/**
 * Parse a clamd INSTREAM reply into a ScanResult. Pure (no socket) so it's
 * unit-testable. clamd answers "stream: OK" for clean and
 * "stream: <Signature> FOUND" for a hit.
 */
export function parseClamavReply(reply: string, scanner = "clamav"): ScanResult {
  if (!/\bFOUND\b/i.test(reply)) return { verdict: null, scanner };
  const sig = reply.replace(/^stream:\s*/i, "").replace(/\s*FOUND\s*$/i, "").trim();
  return { verdict: "virus", action: "reject", labels: sig ? [sig] : undefined, scanner };
}
