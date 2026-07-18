import { Hono } from "hono";

export const health = new Hono();

/** Liveness: process is up. No dependency checks. */
health.get("/health", (c) => c.json({ status: "ok", service: "myronai-api", time: new Date().toISOString() }));
health.get("/v1/health", (c) => c.json({ status: "ok", service: "myronai-api", time: new Date().toISOString() }));

/**
 * Probe helpers — unit-testable without a full HTTP stack. Inject dead clients
 * to assert failure paths.
 */
export async function probeDb(exec?: () => Promise<unknown>): Promise<boolean> {
  try {
    if (exec) {
      await exec();
      return true;
    }
    const { getDb } = await import("@myronai/db");
    const { sql } = await import("drizzle-orm");
    await getDb().execute(sql`SELECT 1`);
    return true;
  } catch {
    return false;
  }
}

export async function probeRedis(ping?: () => Promise<string>): Promise<boolean> {
  try {
    if (ping) {
      const pong = await ping();
      return pong === "PONG";
    }
    const { getRateLimitRedis } = await import("@myronai/queue");
    const pong = await getRateLimitRedis().ping();
    return pong === "PONG";
  } catch {
    return false;
  }
}

/**
 * Readiness: DB + Redis must respond. Returns 503 when either is down so
 * Kubernetes can remove the pod from Service endpoints.
 */
health.get("/readyz", async (c) => {
  const [dbOk, redisOk] = await Promise.all([probeDb(), probeRedis()]);
  const checks = { db: dbOk ? ("ok" as const) : ("fail" as const), redis: redisOk ? ("ok" as const) : ("fail" as const) };
  const ready = dbOk && redisOk;
  return c.json(
    { status: ready ? "ready" : "not_ready", service: "myronai-api", checks, time: new Date().toISOString() },
    ready ? 200 : 503,
  );
});
