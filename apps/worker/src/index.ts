import { env } from "@myronai/config";
import { getQueue, QUEUES, type RedisConnectionOptions } from "@myronai/queue";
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

console.log("▲ MyronAI worker ready");

const shutdown = (signal: string) => {
  console.log(`\n${signal} received, closing workers…`);
  Promise.all(workers.map((w) => w.close()))
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
  setTimeout(() => process.exit(1), 15_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
