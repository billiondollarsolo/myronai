export * from "./schema/index.js";
export * from "./client.js";
import { getDb } from "./client.js";
import type { Database } from "./client.js";

/**
 * Lazy singleton db proxy. Delegates every property access to the cached
 * Drizzle client created on first use. Lets call sites write `db.select()`
 * without threading `getDb()` through every function. The underlying client is
 * created once and reused.
 */
export const db: Database = new Proxy({} as Database, {
  get(_target, prop, receiver) {
    const real = getDb() as unknown as Record<PropertyKey, unknown>;
    const value = real[prop as string];
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(real) : Reflect.get(real, prop, receiver);
  },
}) as Database;
