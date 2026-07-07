import { customType, integer, jsonb, pgTable, text, timestamp } from "./_helpers.js";
import { orgs } from "./org.js";

// ── billing & quotas ───────────────────────────────────────────────────────
export const plans = pgTable("plans", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  stripe_customer_id: text("stripe_customer_id"),
  stripe_subscription_id: text("stripe_subscription_id"),
  status: text("status", { enum: ["active", "trialing", "past_due", "canceled", "incomplete"] })
    .default("active")
    .notNull(),
  monthly_inboxes_limit: integer("monthly_inboxes_limit"),
  monthly_messages_limit: integer("monthly_messages_limit"),
  monthly_storage_mb: integer("monthly_storage_mb"),
  current_period_start: timestamp("current_period_start", { withTimezone: true }),
  current_period_end: timestamp("current_period_end", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const usage_events = pgTable("usage_events", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  metric: text("metric").notNull(),
  count: integer("count").default(1).notNull(),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
  period: text("period").notNull(), // YYYY-MM
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type PlanRow = typeof plans.$inferSelect;
export type UsageEventRow = typeof usage_events.$inferSelect;

// ── semantic search (pgvector) ─────────────────────────────────────────────
// vector column type; only usable when the pgvector extension is installed.
const vectorType = customType<{ data: string; default: false }>({
  dataType() {
    return "vector(1536)";
  },
});

export const message_embeddings = pgTable("message_embeddings", {
  id: text("id").primaryKey(),
  message_id: text("message_id")
    .notNull()
    .$type<string>(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  chunk_index: integer("chunk_index").default(0).notNull(),
  content: text("content").notNull(),
  embedding: vectorType("embedding"),
  model: text("model").default("text-embedding-3-small").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MessageEmbeddingRow = typeof message_embeddings.$inferSelect;
