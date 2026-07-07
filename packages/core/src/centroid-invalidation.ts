import { createRedis } from "@myronai/queue";

/**
 * Cross-process invalidation of the worker's per-org embedding-centroid cache
 * (Phase 6 retraining hook).
 *
 * The API records spam_feedback in-request but the classifier runs in the
 * worker, which caches centroids in-memory with a TTL only (no shared store).
 * So on a feedback write the API PUBLISHES the org_id on a single Redis
 * channel; the worker holds a long-lived subscriber (createRedis, ready-check
 * disabled) that deletes cache[org_id] so the next scan re-averages with the
 * fresh signal. Minimal payload: the raw org_id string, no JSON envelope.
 */
export const CENTROID_INVALIDATE_CHANNEL = "spam:centroid:invalidate";

let _pub: ReturnType<typeof createRedis> | null = null;

/** Publish an org-scoped centroid-cache invalidation. Fire-and-forget. */
export async function publishCentroidInvalidation(org_id: string): Promise<void> {
  if (!_pub) _pub = createRedis();
  await _pub.publish(CENTROID_INVALIDATE_CHANNEL, org_id);
}
