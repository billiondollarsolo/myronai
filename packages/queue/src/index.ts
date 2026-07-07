import { env } from "@myronai/config";
import { Queue, QueueEvents } from "bullmq";
import IORedis from "ioredis";

/**
 * Queue layer. Uses Valkey (Redis-compatible) under the hood via ioredis +
 * BullMQ. Valkey speaks the same RESP protocol, so no client changes are
 * needed — point REDIS_URL at a Valkey server and everything works.
 */

export { Queue, QueueEvents };

export type RedisConnectionOptions = import("ioredis").RedisOptions;

let _connection: RedisConnectionOptions | null = null;

function connection(): RedisConnectionOptions {
  if (_connection) return _connection;
  const url = new URL(env().REDIS_URL);
  _connection = {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    username: url.username || undefined,
    maxRetriesPerRequest: null, // required by BullMQ
  };
  return _connection;
}

/** A dedicated Redis client for non-queue use (pub/sub, cache).
 *
 * `enableReadyCheck` is disabled: it issues an `INFO` command on (re)connect,
 * which Redis rejects once the connection has entered subscriber mode
 * (`Can't execute 'info' … only (P|S)SUBSCRIBE … allowed`). On any reconnect
 * that broke the subscription and silently dropped WS/event fan-out. Ready
 * check is unnecessary for a pub/sub client. */
export function createRedis(): IORedis {
  return new IORedis(env().REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: false });
}

// ── Queue names ────────────────────────────────────────────────────────────
export const QUEUES = {
  ingest: "ingest", // inbound message parsing
  outbound: "outbound", // send via provider
  webhooks: "webhooks", // deliver signed webhooks
  policy: "policy", // evaluate approval policies
  housekeeping: "housekeeping", // expire drafts, cleanup
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

// ── Job data shapes ────────────────────────────────────────────────────────
export interface IngestJob {
  raw_eml_ref: string;
  raw_eml_size: number;
}

export interface OutboundJob {
  message_id: string;
  draft_id?: string;
}

export interface WebhookJob {
  org_id: string;
  event: string;
  payload: Record<string, unknown>;
  inbox_id: string | null;
  /** If set, the webhook worker records this manual redelivery against the original row. */
  manual_delivery_id?: string;
}

export interface PolicyJob {
  draft_id: string;
  action_type: "send" | "reply" | "reply_all" | "forward" | "delete";
}

// Untyped queue store — BullMQ's Queue<T> binds a job-name type parameter we
// don't need. Using `Queue<unknown>` keeps the API simple for callers.
const _queues = new Map<QueueName, Queue>();

/** Get (or lazily create) a named queue. */
export function getQueue(name: QueueName): Queue {
  let q = _queues.get(name);
  if (!q) {
    q = new Queue(name, { connection: connection() });
    _queues.set(name, q);
  }
  return q;
}

/** Enqueue a single job with optional idempotency (jobId dedupes). */
export async function enqueue<T>(
  name: QueueName,
  data: T,
  opts?: { jobId?: string; delay?: number },
): Promise<void> {
  const q = getQueue(name);
  await q.add(name, data as unknown as Record<string, unknown>, { jobId: opts?.jobId, delay: opts?.delay });
}
