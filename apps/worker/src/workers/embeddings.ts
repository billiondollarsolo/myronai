import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { Worker, type Job } from "bullmq";
import { db, schema } from "@myronai/db";
import { embed, embeddingsEnabled, toPgVector } from "@myronai/core";
import { randomId } from "@myronai/config";

/**
 * Embedding worker. Generates vector embeddings for messages that don't have
 * one yet, enabling semantic search.
 *
 * A no-op when no embeddings provider is configured (OPENAI_API_KEY absent) —
 * the job is enqueued by ingest but the worker skips processing cleanly.
 *
 * Triggered either via a recurring job that scans for un-embedded messages, or
 * inline from the ingest worker when embeddings are enabled.
 */
export function startEmbeddingsWorker(connection: import("@myronai/queue").RedisConnectionOptions) {
  return new Worker(
    "embeddings",
    async (job: Job) => {
      if (!embeddingsEnabled()) {
        return { status: "disabled" };
      }

      const { message_id } = job.data as { message_id: string };

      // Load the message
      const rows = await db.select().from(schema.messages).where(eq(schema.messages.id, message_id)).limit(1);
      const msg = rows[0];
      if (!msg) return { status: "not_found" };

      // Skip if already embedded
      const existing = await db
        .select({ id: schema.message_embeddings.id })
        .from(schema.message_embeddings)
        .where(eq(schema.message_embeddings.message_id, message_id))
        .limit(1);
      if (existing[0]) return { status: "exists" };

      // Build the text to embed (subject + clean body)
      const text = `${msg.subject}\n\n${msg.extracted_text ?? msg.text_body ?? ""}`.trim();
      if (!text || text.length < 5) return { status: "too_short" };

      try {
        const vec = await embed(text);
        await db.insert(schema.message_embeddings).values({
          id: `emb_${randomId().slice(0, 20)}`,
          message_id,
          org_id: msg.org_id,
          chunk_index: 0,
          content: text.slice(0, 1000),
          embedding: toPgVector(vec) as unknown as never, // vector column; drizzle types it loosely
        });
        return { status: "embedded", dims: vec.length };
      } catch (err) {
        console.error(`[embeddings] failed for ${message_id}:`, err instanceof Error ? err.message : err);
        throw err; // retry
      }
    },
    { connection, concurrency: 4 },
  );
}

/**
 * Backfill: enqueue embedding jobs for messages that don't have embeddings yet.
 * Called on a recurring schedule by the worker entry point.
 */
export async function backfillEmbeddings(batch = 50): Promise<number> {
  if (!embeddingsEnabled()) return 0;
  const { enqueue, QUEUES } = await import("@myronai/queue");
  // Find messages without embeddings (anti-join)
  const pending = await db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .leftJoin(
      schema.message_embeddings,
      eq(schema.message_embeddings.message_id, schema.messages.id),
    )
    .where(isNull(schema.message_embeddings.id))
    .orderBy(desc(schema.messages.created_at))
    .limit(batch);

  let count = 0;
  for (const m of pending) {
    await enqueue("embeddings" as never, { message_id: m.id });
    count++;
  }
  return count;
}

// Suppress unused-import warnings for SQL helpers reserved for future use.
void and;
void sql;
