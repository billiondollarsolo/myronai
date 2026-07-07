import { env } from "@myronai/config";
import { getQueue, QUEUES, createRedis, type RedisConnectionOptions } from "@myronai/queue";
import { CENTROID_INVALIDATE_CHANNEL } from "@myronai/core";
import { invalidateCentroids } from "./lib/scanners/embedding.js";
import { startIngestWorker } from "./workers/ingest.js";
import { startOutboundWorker } from "./workers/outbound.js";
import { startWebhooksWorker } from "./workers/webhooks.js";
import { startHousekeepingWorker } from "./workers/housekeeping.js";
import { startEmbeddingsWorker } from "./workers/embeddings.js";

/**
 * MyronAI worker process. Runs all BullMQ workers in a single process for
 * simplicity in self-hosted deployments. For higher throughput you can split
 * each worker into its own process — they're independent.
 */
function connection(): RedisConnectionOptions {
  const url = new URL(env().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    username: url.username || undefined,
    maxRetriesPerRequest: null,
  };
}

console.log("▲ MyronAI worker starting…");

const workers = [
  startIngestWorker(connection()),
  startOutboundWorker(connection()),
  startWebhooksWorker(connection()),
  startHousekeepingWorker(connection()),
  startEmbeddingsWorker(connection()),
];

// Schedule recurring housekeeping (every 60s)
const housekeepingQueue = getQueue(QUEUES.housekeeping);
housekeepingQueue.add(
  "housekeeping-tick",
  {},
  {
    repeat: { pattern: "* * * * *" }, // every minute
    jobId: "housekeeping-tick",
  },
);

for (const w of workers) {
  w.on("failed", (job, err) => {
    console.error(`[worker:${w.name}] job ${job?.id ?? "?"} failed:`, err.message);
  });
  console.log(`  ✓ ${w.name} worker ready`);
}

// ── Phase 6 retraining hook: bust the in-memory centroid cache on feedback ──
// The API publishes an org_id (raw string) on CENTROID_INVALIDATE_CHANNEL when
// a human marks a thread spam/not-spam. We hold a dedicated subscriber
// (createRedis → enableReadyCheck disabled, see packages/queue) and drop that
// org's centroids so the next embedding scan retrains with the fresh signal.
const centroidSub = createRedis();
centroidSub.subscribe(CENTROID_INVALIDATE_CHANNEL).catch((err) => {
  console.error("[worker] centroid-invalidate subscribe failed:", err instanceof Error ? err.message : err);
});
centroidSub.on("message", (_channel, org_id) => {
  if (org_id) invalidateCentroids(org_id);
});

console.log("▲ MyronAI worker ready");

const shutdown = (signal: string) => {
  console.log(`\n${signal} received, closing workers…`);
  centroidSub.quit().catch(() => {});
  Promise.all(workers.map((w) => w.close()))
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
  setTimeout(() => process.exit(1), 15_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
