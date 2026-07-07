import { sql } from "drizzle-orm";
import { bigserial, boolean, customType, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/** Standard timestamp columns shared across tables. */
export const createdAt = () =>
  timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull();

export const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true, mode: "date" })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date());

export { sql, bigserial, boolean, customType, integer, jsonb, pgTable, text, timestamp, uniqueIndex };
