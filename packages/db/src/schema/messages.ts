import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "./_helpers.js";
import { inboxes } from "./domains.js";
import { orgs } from "./org.js";

// ── labels (per-inbox; agent workflow state machine) ────────────────────────
export const labels = pgTable("labels", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  inbox_id: text("inbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").default("#6b7280").notNull(),
});

// ── threads ─────────────────────────────────────────────────────────────────
export const threads = pgTable("threads", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  inbox_id: text("inbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  snippet: text("snippet"),
  last_message_at: timestamp("last_message_at", { withTimezone: true }).defaultNow().notNull(),
  labels: text("labels").array().notNull().default([]),
  participants: text("participants").array().notNull().default([]),
  unread: boolean("unread").default(true).notNull(),
  message_count: integer("message_count").default(0).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // Gmail-style folder flags
  starred: boolean("starred").default(false).notNull(),
  archived: boolean("archived").default(false).notNull(),
  trashed: boolean("trashed").default(false).notNull(),
});

// ── messages ────────────────────────────────────────────────────────────────
export const messages = pgTable("messages", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  thread_id: text("thread_id")
    .notNull()
    .references(() => threads.id, { onDelete: "cascade" }),
  inbox_id: text("inbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  from_address: text("from_address").notNull(),
  to_addresses: text("to_addresses").array().notNull().default([]),
  cc_addresses: text("cc_addresses").array().notNull().default([]),
  bcc_addresses: text("bcc_addresses").array().notNull().default([]),
  subject: text("subject").notNull(),
  text_body: text("text_body"),
  html_body: text("html_body"),
  // agent-friendly: reply/quote history stripped
  extracted_text: text("extracted_text"),
  extracted_html: text("extracted_html"),
  raw_eml_ref: text("raw_eml_ref"),
  direction: text("direction", { enum: ["inbound", "outbound"] }).notNull(),
  status: text("status", {
    enum: ["received", "queued", "sent", "delivered", "bounced", "complained", "failed"],
  })
    .default("received")
    .notNull(),
  message_id_header: text("message_id_header"),
  /** Provider-assigned message id for bounce/complaint attribution (nullable). */
  provider_message_id: text("provider_message_id"),
  in_reply_to: text("in_reply_to"),
  references: text("references_headers").array().notNull().default([]),
  headers: jsonb("headers").$type<Record<string, string>>().default({}).notNull(),
  // Inbound verdict (null = clean). spam/blocked/unauthenticated are segregated
  // from default list/search results.
  verdict: text("verdict", { enum: ["spam", "blocked", "unauthenticated"] }),
  auth_results: jsonb("auth_results").$type<{ spf?: string; dkim?: string; dmarc?: string }>(),
  // Per-scanner results for why-flagged explainability (null = no meaningful hits).
  // Only entries with a verdict or labels are stored; clean nulls are filtered out.
  scanner_results:
    jsonb("scanner_results").$type<
      { scanner: string; verdict: "spam" | "virus" | null; score?: number; action?: "reject" | "flag"; labels?: string[] }[]
    >(),
  // At-least-once ingest side-effects latch. The row is inserted (dedup index),
  // then forwards/webhooks/metering run; this flips true only AFTER they complete.
  // A crash between the insert commit and side-effects leaves it false, so a retry
  // re-runs the (idempotent) downstream instead of short-circuiting as a duplicate.
  side_effects_done: boolean("side_effects_done").default(false).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── attachments ─────────────────────────────────────────────────────────────
export const attachments = pgTable(
  "attachments",
  {
    id: text("id").primaryKey(),
    message_id: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    content_type: text("content_type").notNull(),
    size: integer("size").notNull(),
    storage_key: text("storage_key").notNull(),
    cid: text("cid"),
    // Extracted plaintext for SAFE attachment types (text/plain, application/json,
    // text/csv, text/markdown) under a size cap; folded into message search.
    // Binary/unknown/oversized attachments leave this null.
    search_text: text("search_text"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    // Defense-in-depth: the storage key already embeds a unique attId
    // (attachments/<msgId>/<attId>/<name>), so collisions can't happen in
    // practice — but a unique index guarantees one blob per key even if the
    // key derivation ever regresses.
    storageKeyUniq: uniqueIndex("idx_attachments_storage_key").on(t.storage_key),
  }),
);

export type MessageRow = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type ThreadRow = typeof threads.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
