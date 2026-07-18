import type { ScanResult } from "@myronai/core";

/** Input a scanner sees for one message. */
export interface ScanContext {
  raw: Buffer;
  from: string;
  ip?: string;
  helo?: string;
  /**
   * Parsed plaintext body, when the caller already parsed the message. Optional
   * and backward-compatible — scanners that only need the raw MIME ignore it.
   * The embedding scanner uses it to build a query vector comparable to the
   * stored message_embeddings, so it must be the SAME source (plaintext only, no
   * HTML fallback) that the embeddings worker uses for extracted_text/text_body.
   */
  subject?: string;
  text?: string | null;
  /** Org id for the destination inbox — the embedding scanner scopes centroids by org. */
  org_id?: string;
}

/**
 * An inbound content scanner. Mirrors the outbound `IOutboundProvider` pattern:
 * a small interface with many implementations, selected by env at runtime.
 * Implementations MUST be fail-open — never throw for a transient failure;
 * return `{ verdict: null }` so mail is never lost when a scanner is down.
 */
export interface Scanner {
  readonly name: string;
  /**
   * When true, this scanner's failure is dangerous to fail-open (e.g. a virus
   * scanner): under SPAM_SCANNER_FAIL_CLOSED its throw becomes a reject rather
   * than delivering unscanned mail. Optional/back-compat — when omitted, the
   * verdict layer falls back to the historical clamav/virus name match, so a
   * future reject-class scanner isn't silently fail-open.
   */
  readonly rejectClass?: boolean;
  scan(ctx: ScanContext): Promise<ScanResult>;
}
