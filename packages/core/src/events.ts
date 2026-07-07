import type { EventName, BaseEvent } from "@myronai/contracts";
import { createRedis } from "@myronai/queue";

let _pub: Awaited<ReturnType<typeof createRedis>> | null = null;

/** Publish an event to inbox + org Redis channels for WS fan-out. */
export async function publishEvent<T>(event: BaseEvent<T>): Promise<void> {
  const redis = pubClient();
  await redis.publish(`inbox:${event.inbox_id}`, JSON.stringify(event));
  await redis.publish(`org:${event.org_id}`, JSON.stringify(event));
}

function pubClient() {
  if (!_pub) _pub = createRedis();
  return _pub;
}

/** Build a typed event object. */
export function makeEvent<T>(
  type: EventName,
  inbox_id: string,
  org_id: string,
  data: T,
): BaseEvent<T> {
  return { type, at: new Date().toISOString(), inbox_id, org_id, data };
}
