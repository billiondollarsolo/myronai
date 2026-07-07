import { drizzle } from "drizzle-orm/postgres-js";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

export type Database = PostgresJsDatabase<typeof schema>;

let _client: postgres.Sql | null = null;
let _db: Database | null = null;

/**
 * Create (or return the cached) Drizzle client. The query client is kept
 * module-level so workers and the API share a single connection pool.
 */
export function createDb(url?: string): Database {
  if (_db) return _db;
  const databaseUrl = url ?? process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not set");
  }
  _client = postgres(databaseUrl, {
    max: 20,
    prepare: false,
    onnotice: () => {}, // silence non-critical notices in dev
  });
  _db = drizzle(_client, { schema });
  return _db;
}

export function getDb(): Database {
  return createDb();
}

export async function closeDb(): Promise<void> {
  if (_client) {
    await _client.end();
    _client = null;
    _db = null;
  }
}

export { schema };
