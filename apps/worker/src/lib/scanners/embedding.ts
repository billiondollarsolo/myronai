import {
  embeddingsEnabled,
  embed,
  extractCleanText,
  classifyByCentroid,
  averageVectors,
  type ScanResult,
} from "@myronai/core";
import { env } from "@myronai/config";
import type { Scanner, ScanContext } from "./types.js";

/**
 * Embedding-based spam classifier (spam plan Phase 4, v1 centroid).
 *
 * Embeds the incoming message with the SAME subject+clean-text recipe that
 * populated message_embeddings, then scores it by cosine margin between the
 * org's SPAM and HAM centroids. Above SPAM_EMBEDDING_THRESHOLD → flag spam.
 *
 * Reuses the existing embed() fn and the shared db (no new deps). Fail-open and
 * cold-start-safe: disabled provider, thin corpus, or any error → clean verdict.
 *
 * ponytail: centroids are built from a BOUNDED sample (CENTROID_SAMPLE_CEIL
 * most-recent labeled embeddings per class) and CACHED in-memory per org for
 * CACHE_TTL_MS — we never re-average the whole corpus on every message. The
 * cache is a plain Map, invalidated only by TTL (mark-as-spam retraining is
 * Phase 6); the worker is a single process so no cross-node coherence needed.
 */

// ponytail: per-class ceiling on how many recent labeled vectors we average.
// Bounds the query + JS work; a centroid barely moves past a few hundred samples.
const CENTROID_SAMPLE_CEIL = 300;

interface CentroidPair {
  spam: number[] | null;
  ham: number[] | null;
  spamCount: number;
  hamCount: number;
  expires: number;
}

// ponytail: in-memory TTL cache, org_id -> centroids. No eviction beyond TTL —
// org count is small and each entry is two 1536-float arrays.
const cache = new Map<string, CentroidPair>();

/**
 * Drop an org's cached centroids so the next scan re-averages from scratch.
 * Called by the worker's Redis subscriber on a spam_feedback write (Phase 6
 * retraining hook) — the API can't reach this process's Map directly.
 */
export function invalidateCentroids(org_id: string): void {
  cache.delete(org_id);
}

export class EmbeddingScanner implements Scanner {
  readonly name = "embedding";

  async scan(ctx: ScanContext): Promise<ScanResult> {
    try {
      // No provider → no-op. embed() would throw otherwise.
      if (!embeddingsEnabled()) return { verdict: null, scanner: this.name };
      // No org → can't scope centroids. (ingest always supplies it.)
      if (!ctx.org_id) return { verdict: null, scanner: this.name };

      const { threshold, minSamples } = thresholds();
      const centroids = await this.getCentroids(ctx.org_id);

      // Cold start: never classify without a corpus on BOTH sides.
      if (
        !centroids.spam ||
        !centroids.ham ||
        centroids.spamCount < minSamples ||
        centroids.hamCount < minSamples
      ) {
        return { verdict: null, scanner: this.name };
      }

      const text = buildEmbedText(ctx);
      if (!text || text.length < 5) return { verdict: null, scanner: this.name };

      const vec = await embed(text);
      const margin = classifyByCentroid(vec, centroids.spam, centroids.ham);
      if (margin === null || margin < threshold) {
        return { verdict: null, scanner: this.name };
      }
      return {
        verdict: "spam",
        action: "flag",
        // Surface the cosine margin as the score (higher = more spam-like).
        score: margin,
        labels: ["embedding"],
        scanner: this.name,
      };
    } catch (e) {
      // Fail-open: any error (embed failure, DB hiccup) → clean.
      console.error("[scanners] embedding failed:", e instanceof Error ? e.message : e);
      return { verdict: null, scanner: this.name };
    }
  }

  /** Fetch (or reuse a cached) spam/ham centroid pair for an org. */
  private async getCentroids(org_id: string): Promise<CentroidPair> {
    const now = Date.now();
    const cached = cache.get(org_id);
    if (cached && cached.expires > now) return cached;

    // Lazy-import db so the registry stays env-driven and this file has no
    // top-level DB dependency (keeps pure-ish scanners cheap to load).
    const { db } = await import("@myronai/db");
    const { sql } = await import("drizzle-orm");

    const spam = await fetchClassVectors(db, sql, org_id, "spam");
    const ham = await fetchClassVectors(db, sql, org_id, "ham");

    const pair: CentroidPair = {
      spam: averageVectors(spam),
      ham: averageVectors(ham),
      spamCount: spam.length,
      hamCount: ham.length,
      expires: now + thresholds().cacheTtlMs,
    };
    cache.set(org_id, pair);
    return pair;
  }
}

/** Build the query text with the SAME recipe as the embeddings worker. */
function buildEmbedText(ctx: ScanContext): string {
  const body = extractCleanText(ctx.text ?? "") ?? "";
  return `${ctx.subject ?? ""}\n\n${body}`.trim();
}

function thresholds(): { threshold: number; minSamples: number; cacheTtlMs: number } {
  const e = env();
  return {
    threshold: e.SPAM_EMBEDDING_THRESHOLD,
    minSamples: e.SPAM_EMBEDDING_MIN_SAMPLES,
    cacheTtlMs: e.SPAM_EMBEDDING_CACHE_TTL_MS,
  };
}

/**
 * Fetch up to CENTROID_SAMPLE_CEIL most-recent embeddings for one class (spam
 * or ham) in an org.
 *
 * Baseline signal: a message is "spam" when messages.verdict = 'spam' OR its
 * thread carries the 'spam' label; everything else is "ham".
 *
 * Phase 6 human feedback OVERRIDES the baseline. `hf` is the latest human
 * spam_feedback label for the message's thread:
 *   - hf = 'spam'  → force this thread's messages into the SPAM class
 *   - hf = 'ham'   → force them into the HAM class (a strong not-spam signal),
 *                    even if verdict/label still say spam (the human corrected it)
 * When there's no human feedback (hf IS NULL) we fall back to the baseline.
 */
async function fetchClassVectors(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sql: any,
  org_id: string,
  cls: "spam" | "ham",
): Promise<number[][]> {
  // Latest human feedback label for the message's thread (spam | ham | NULL).
  // Correlated subquery: newest row wins.
  const hf = sql`(
    SELECT f.label FROM spam_feedback f
    WHERE f.org_id = e.org_id AND f.thread_id = m.thread_id AND f.source = 'human'
    ORDER BY f.created_at DESC LIMIT 1
  )`;
  const baselineSpam = sql`(m.verdict = 'spam' OR t.labels @> ARRAY['spam'])`;
  // Effective class: human feedback overrides the baseline when present.
  const isSpam = sql`(CASE WHEN ${hf} = 'spam' THEN true
                           WHEN ${hf} = 'ham'  THEN false
                           ELSE ${baselineSpam} END)`;
  const classFilter = cls === "spam" ? isSpam : sql`NOT ${isSpam}`;

  const rows = await db.execute(sql`
    SELECT e.embedding::text AS embedding
    FROM message_embeddings e
    JOIN messages m ON m.id = e.message_id
    JOIN threads t ON t.id = m.thread_id
    WHERE e.org_id = ${org_id}
      AND e.embedding IS NOT NULL
      AND ${classFilter}
    ORDER BY e.created_at DESC
    LIMIT ${CENTROID_SAMPLE_CEIL}
  `);

  const out: number[][] = [];
  for (const r of rows as Iterable<{ embedding: string | null }>) {
    const vec = parsePgVector(r.embedding);
    if (vec) out.push(vec);
  }
  return out;
}

/** Parse a pgvector text literal "[0.1,0.2,...]" into number[]. */
function parsePgVector(literal: string | null): number[] | null {
  if (!literal) return null;
  const inner = literal.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!inner) return null;
  const nums = inner.split(",").map(Number);
  return nums.some(Number.isNaN) ? null : nums;
}
