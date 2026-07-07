import { sql } from "drizzle-orm";
import { db } from "@myronai/db";

/**
 * Semantic search via pgvector.
 *
 * Generates embeddings for message content (subject + extracted_text), stores
 * them in `message_embeddings`, and runs hybrid search (FTS for keywords +
 * cosine similarity for semantics) ranked by a combined score.
 *
 * Embeddings provider: OpenAI text-embedding-3-small (1536 dims) when
 * OPENAI_API_KEY is set; otherwise the embedding worker is a no-op and search
 * gracefully falls back to FTS only. This keeps the stack runnable without an
 * OpenAI key, while making vector search available the moment one is added.
 */

const EMBED_DIM = 1536;
const MODEL = "text-embedding-3-small";

/** True when an embeddings provider is configured. */
export function embeddingsEnabled(): boolean {
  return !!process.env.OPENAI_API_KEY || !!process.env.EMBEDDINGS_BASE_URL;
}

/**
 * Generate an embedding vector for text via the configured provider.
 * Returns a number[] of length EMBED_DIM. Throws if no provider configured.
 */
export async function embed(text: string): Promise<number[]> {
  const apiKey = process.env.OPENAI_API_KEY;
  const baseUrl = process.env.EMBEDDINGS_BASE_URL ?? "https://api.openai.com/v1";
  if (!apiKey) throw new Error("No embeddings provider configured (set OPENAI_API_KEY)");

  const res = await fetch(`${baseUrl}/embeddings`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.EMBEDDINGS_MODEL ?? MODEL,
      input: text.slice(0, 8000), // cap input length
    }),
  });
  if (!res.ok) {
    throw new Error(`Embeddings API error ${res.status}: ${await res.text()}`);
  }
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  const vec = json.data[0]?.embedding;
  if (!vec || vec.length !== EMBED_DIM) {
    throw new Error(`Unexpected embedding dimension: ${vec?.length}`);
  }
  return vec;
}

/** Serialize a number[] to a Postgres vector literal: "[0.1,0.2,...]" */
export function toPgVector(vec: number[]): string {
  return `[${vec.join(",")}]`;
}

export interface HybridSearchResult {
  message_id: string;
  thread_id: string;
  inbox_id: string;
  subject: string;
  from_address: string;
  snippet: string;
  fts_rank: number;
  semantic_score: number;
  combined_score: number;
}

/**
 * Hybrid search: combines full-text and semantic similarity. Falls back to
 * FTS-only when no query embedding is provided (or pgvector unavailable).
 *
 * `queryEmbedding` is optional; pass null for keyword-only search.
 */
export async function hybridSearch(opts: {
  org_id: string;
  inbox_ids?: string[] | null;
  query: string;
  queryEmbedding?: number[] | null;
  limit?: number;
  offset?: number;
}): Promise<{ items: HybridSearchResult[]; total: number; mode: "hybrid" | "fts" }> {
  const { org_id, query, queryEmbedding, limit = 50, offset = 0 } = opts;
  const inboxFilter = opts.inbox_ids
    ? sql`AND m.inbox_id = ANY(${opts.inbox_ids}::text[])`
    : sql``;

  // Semantic path: when we have an embedding, join against message_embeddings
  // and combine scores. FTS rank is always computed.
  if (queryEmbedding && queryEmbedding.length === EMBED_DIM) {
    const vecLiteral = toPgVector(queryEmbedding);
    try {
      const hybridRows = await db.execute<Record<string, unknown>>(sql`
        WITH fts AS (
          SELECT m.id, m.thread_id, m.inbox_id, m.subject, m.from_address,
                 m.extracted_text,
                 ts_rank(to_tsvector('english', coalesce(m.subject,'') || ' ' || coalesce(m.extracted_text, m.text_body,'')), plainto_tsquery('english', ${query})) AS fts_rank
          FROM ${sql.identifier("messages")} m
          WHERE m.org_id = ${org_id} ${inboxFilter}
            AND to_tsvector('english', coalesce(m.subject,'') || ' ' || coalesce(m.extracted_text, m.text_body,'')) @@ plainto_tsquery('english', ${query})
        )
        SELECT fts.id AS message_id, fts.thread_id, fts.inbox_id, fts.subject, fts.from_address,
               LEFT(coalesce(fts.extracted_text, ''), 200) AS snippet,
               fts.fts_rank,
               COALESCE(1 - (e.embedding <=> ${vecLiteral}::vector), 0) AS semantic_score,
               (fts.fts_rank + COALESCE(1 - (e.embedding <=> ${vecLiteral}::vector), 0) * 0.5) AS combined_score
        FROM fts
        LEFT JOIN ${sql.identifier("message_embeddings")} e ON e.message_id = fts.id
        ORDER BY combined_score DESC
        LIMIT ${limit} OFFSET ${offset}
      `);
      const items = hybridRows as unknown as HybridSearchResult[];
      return { items, total: items.length, mode: "hybrid" };
    } catch {
      // pgvector extension missing or query error → fall back to FTS
      return ftsOnly({ org_id, query, inboxFilter, limit, offset });
    }
  }

  return ftsOnly({ org_id, query, inboxFilter, limit, offset });
}

async function ftsOnly(opts: {
  org_id: string;
  query: string;
  inboxFilter: ReturnType<typeof sql>;
  limit: number;
  offset: number;
}): Promise<{ items: HybridSearchResult[]; total: number; mode: "hybrid" | "fts" }> {
  const { org_id, query, inboxFilter, limit, offset } = opts;
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT m.id AS message_id, m.thread_id, m.inbox_id, m.subject, m.from_address,
           LEFT(coalesce(m.extracted_text, m.text_body, ''), 200) AS snippet,
           ts_rank(to_tsvector('english', coalesce(m.subject,'') || ' ' || coalesce(m.extracted_text, m.text_body,'')), plainto_tsquery('english', ${query})) AS fts_rank,
           0::float AS semantic_score,
           ts_rank(to_tsvector('english', coalesce(m.subject,'') || ' ' || coalesce(m.extracted_text, m.text_body,'')), plainto_tsquery('english', ${query})) AS combined_score
    FROM ${sql.identifier("messages")} m
    WHERE m.org_id = ${org_id} ${inboxFilter}
      AND to_tsvector('english', coalesce(m.subject,'') || ' ' || coalesce(m.extracted_text, m.text_body,'')) @@ plainto_tsquery('english', ${query})
    ORDER BY combined_score DESC, m.created_at DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  const items = rows as unknown as HybridSearchResult[];
  return { items, total: items.length, mode: "fts" };
}

export { EMBED_DIM, MODEL };
