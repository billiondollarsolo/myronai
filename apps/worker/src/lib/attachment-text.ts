/**
 * Attachment text extraction for search (borrow #4).
 *
 * Only SAFE, self-evidently-textual attachment types are extracted, and only
 * under a size cap. Everything else (binary, unknown, oversized) yields null so
 * the DB column stays null and search ignores it. This is deliberately
 * conservative: no parsing of PDFs/office formats, no charset guessing beyond
 * UTF-8 — just decode bytes we already know are text.
 */

/** MIME types we consider safe to decode as UTF-8 text. */
const SAFE_TYPES = new Set([
  "text/plain",
  "application/json",
  "text/csv",
  "text/markdown",
]);

/** Default cap: skip attachments larger than 256 KiB. */
export const MAX_EXTRACT_BYTES = 256 * 1024;

/** True when a content-type is in the safe-to-extract allowlist. */
export function isExtractableType(contentType: string | undefined | null): boolean {
  if (!contentType) return false;
  // Strip any ";charset=..." parameter and normalize.
  const base = contentType.split(";")[0]!.trim().toLowerCase();
  return SAFE_TYPES.has(base);
}

/**
 * Decide whether an attachment's bytes should be extracted for search, and if
 * so return the decoded text. Returns null for unsafe types, oversized content,
 * empty/missing content, or any decode error. Never throws.
 *
 * @param contentType the attachment MIME type
 * @param content     the raw attachment bytes (Buffer)
 * @param maxBytes    size cap in bytes (default 256 KiB)
 */
export function extractAttachmentText(
  contentType: string | undefined | null,
  content: Buffer | undefined | null,
  maxBytes: number = MAX_EXTRACT_BYTES,
): string | null {
  if (!isExtractableType(contentType)) return null;
  if (!content || content.length === 0) return null;
  if (content.length > maxBytes) return null;
  try {
    const text = content.toString("utf8").trim();
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}
