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
