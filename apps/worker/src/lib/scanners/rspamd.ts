import type { ScanResult } from "@myronai/core";
import type { Scanner, ScanContext } from "./types.js";

/**
 * Rspamd content scanner. POSTs the raw message to Rspamd's /checkv2 HTTP API
 * and maps its `action` to a verdict. The connecting IP / HELO / envelope
 * sender are passed as Rspamd headers so RBL, SPF and reputation checks are
 * accurate. Spam is FLAGGED (segregated), never hard-rejected here — a false
 * positive should hide mail, not destroy it.
 */
export class RspamdScanner implements Scanner {
  readonly name = "rspamd";
  constructor(private readonly url: string) {}

  async scan(ctx: ScanContext): Promise<ScanResult> {
    const res = await fetch(`${this.url.replace(/\/$/, "")}/checkv2`, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        ...(ctx.ip ? { Ip: ctx.ip } : {}),
        ...(ctx.helo ? { Helo: ctx.helo } : {}),
        ...(ctx.from ? { From: ctx.from } : {}),
      },
      body: new Uint8Array(ctx.raw),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { verdict: null, scanner: this.name };
    const body = (await res.json()) as {
      action?: string;
      score?: number;
      symbols?: Record<string, unknown>;
    };
    // Rspamd actions: "reject" / "add header" / "rewrite subject" all mean spam;
    // "no action" / "greylist" / "soft reject" are not segregated here.
    const isSpam =
      body.action === "reject" || body.action === "add header" || body.action === "rewrite subject";
    return {
      verdict: isSpam ? "spam" : null,
      action: isSpam ? "flag" : undefined,
      score: typeof body.score === "number" ? body.score : undefined,
      labels: body.symbols ? Object.keys(body.symbols) : undefined,
      scanner: this.name,
    };
  }
}
