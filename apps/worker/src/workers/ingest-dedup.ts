import { hashString } from "@myronai/config";

/**
 * Pure ingest-dedup helpers, split out of ingest.ts so they can be unit-tested
 * without dragging in the worker's BullMQ/Redis/DB imports (which open live
 * connections and hang a test process). Depends only on @myronai/config.
 */

/**
 * Synthesize a stable dedup id for mail that arrives WITHOUT a Message-ID header.
 *
 * Without a header the (inbox_id, message_id_header, direction) partial unique
 * index cannot de-dupe headerless redeliveries, so the same message could be
 * ingested twice. We derive a deterministic id from stable content — the raw EML
 * bytes when available (byte-identical across BullMQ retries of the same job),
 * otherwise a composite of from + subject + date + body. The result is:
 *   - deterministic: identical content -> identical id (so redelivery de-dupes),
 *   - discriminating: different content -> different id (no false collisions),
 *   - never null/empty: always satisfies the index's "<> ''" predicate.
 *
 * The "synthetic-...@myronai" shape keeps it clearly distinguishable from a
 * real upstream Message-ID.
 */
export function syntheticMessageId(input: {
  raw?: Buffer | Uint8Array | string | null;
  from?: string | null;
  subject?: string | null;
  date?: Date | string | null;
  body?: string | null;
}): string {
  const raw = input.raw;
  const rawLen = raw == null ? 0 : typeof raw === "string" ? raw.length : raw.byteLength;
  let basis: string;
  if (rawLen > 0) {
    basis = typeof raw === "string" ? raw : Buffer.from(raw as Uint8Array).toString("utf8");
  } else {
    const date = input.date instanceof Date ? input.date.toISOString() : input.date ?? "";
    // JSON.stringify gives unambiguous field boundaries (each element is quoted +
    // escaped), so content that contains a delimiter can't forge a collision.
    basis = JSON.stringify([input.from ?? "", input.subject ?? "", date, input.body ?? ""]);
  }
  return `<synthetic-${hashString(basis)}@myronai>`;
}

/**
 * Decide whether the at-least-once downstream (forwards + webhooks + metering)
 * must still run for a row. True until `side_effects_done` is explicitly true, so
 * a crash between the insert commit and the downstream (or a legacy row missing
 * the column) fails safe toward re-running the idempotent side-effects rather
 * than losing them.
 */
export function needsSideEffects(row: { side_effects_done?: boolean | null } | null | undefined): boolean {
  return row?.side_effects_done !== true;
}
