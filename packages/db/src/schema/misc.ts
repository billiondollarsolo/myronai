import { bigserial, integer, jsonb, pgTable, text, timestamp } from "./_helpers.js";
import { orgs } from "./org.js";

// ── webhooks ────────────────────────────────────────────────────────────────
export const webhooks = pgTable("webhooks", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  // Pod (tenant) this webhook belongs to. NULL = org-level (all pods).
  pod_id: text("pod_id"),
  url: text("url").notNull(),
  events: text("events").array().notNull().default([]),
  // Optional inbox filter: when non-empty, only events for these inboxes are delivered.
  inbox_ids: text("inbox_ids").array(),
  secret: text("secret").notNull(),
  status: text("status", { enum: ["active", "disabled"] }).default("active").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── webhook deliveries (retry log) ──────────────────────────────────────────
export const webhook_deliveries = pgTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  webhook_id: text("webhook_id")
    .notNull()
    .references(() => webhooks.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  payload: jsonb("payload").notNull(),
  response_status: integer("response_status"),
  response_body: text("response_body"),
  attempts: integer("attempts").default(0).notNull(),
  delivered_at: timestamp("delivered_at", { withTimezone: true }),
  next_retry_at: timestamp("next_retry_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── audit log (every privileged action) ─────────────────────────────────────
export const audit_log = pgTable("audit_log", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  actor_type: text("actor_type", { enum: ["user", "api_key", "system"] }).notNull(),
  actor_id: text("actor_id"),
  action: text("action").notNull(),
  target_type: text("target_type"),
  target_id: text("target_id"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
  ip: text("ip"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── idempotency records (dedupe creates by (api_key, idempotency-key)) ──────
export const idempotency_records = pgTable("idempotency_records", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  key_hash: text("key_hash").notNull(), // hash of (api_key_id + client_id)
  client_id: text("client_id").notNull(),
  request_path: text("request_path").notNull(),
  response_status: integer("response_status").notNull(),
  response_body: jsonb("response_body").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhook_deliveries.$inferSelect;
export type AuditLogRow = typeof audit_log.$inferSelect;
export type IdempotencyRow = typeof idempotency_records.$inferSelect;

// ── event_log: high-volume message/API events (admin-toggleable) ────────────
// Separate from audit_log (permanent, always-on). Opt-in per org via settings.
// Uses bigserial PK for high-volume insert performance.
export const event_log = pgTable("event_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  org_id: text("org_id").notNull(),
  category: text("category").notNull(), // message | api_access
  event_type: text("event_type").notNull(),
  actor_type: text("actor_type"),
  actor_id: text("actor_id"),
  target_type: text("target_type"),
  target_id: text("target_id"),
  ip: text("ip"),
  user_agent: text("user_agent"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type EventLogRow = typeof event_log.$inferSelect;
