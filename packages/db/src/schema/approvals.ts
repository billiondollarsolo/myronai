import { boolean, integer, jsonb, pgTable, text, timestamp } from "./_helpers.js";
import { agents, inboxes } from "./domains.js";
import { orgs } from "./org.js";

// ── approval policies (declarative rules; evaluated by worker) ──────────────
export const approval_policies = pgTable("approval_policies", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  agent_id: text("agent_id").references(() => agents.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  scope: text("scope", { enum: ["agent", "inbox", "org"] }).default("agent").notNull(),
  rules: jsonb("rules")
    .$type<
      {
        conditions: { field: string; op?: string; value?: unknown }[];
        effect: "require_approval" | "allow" | "deny";
        reason?: string;
      }[]
    >()
    .notNull()
    .default([]),
  default_effect: text("default_effect", {
    enum: ["require_approval", "allow", "deny"],
  })
    .default("require_approval")
    .notNull(),
  auto_reject_after_minutes: integer("auto_reject_after_minutes"),
  is_active: boolean("is_active").default(true).notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── drafts (pending_approval = awaiting human; agent cannot bypass) ─────────
export const drafts = pgTable("drafts", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  inbox_id: text("inbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  agent_id: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
  to_addresses: text("to_addresses").array().notNull().default([]),
  cc_addresses: text("cc_addresses").array().notNull().default([]),
  bcc_addresses: text("bcc_addresses").array().notNull().default([]),
  subject: text("subject").notNull(),
  text_body: text("text_body"),
  html_body: text("html_body"),
  state: text("state", {
    enum: ["draft", "pending_approval", "approved", "rejected", "sent", "expired"],
  })
    .default("pending_approval")
    .notNull(),
  created_by_policy_id: text("created_by_policy_id"),
  reply_to_message_id: text("reply_to_message_id"),
  decided_at: timestamp("decided_at", { withTimezone: true }),
  decided_by: text("decided_by"),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  // Scheduled send: when set + send_status='scheduled', the housekeeping sweep
  // dispatches the draft at/after send_at.
  send_at: timestamp("send_at", { withTimezone: true }),
  send_status: text("send_status", { enum: ["scheduled", "sending", "sent", "failed"] }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// ── approval requests (the human queue; one per gated action) ───────────────
export const approval_requests = pgTable("approval_requests", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  policy_id: text("policy_id").references(() => approval_policies.id, { onDelete: "set null" }),
  agent_id: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
  draft_id: text("draft_id").references(() => drafts.id, { onDelete: "cascade" }),
  action_type: text("action_type", {
    enum: ["send", "reply", "reply_all", "forward", "delete"],
  }).notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status", {
    enum: ["pending", "approved", "rejected", "expired", "executed"],
  })
    .default("pending")
    .notNull(),
  reason: text("reason"),
  decided_by: text("decided_by"),
  decided_at: timestamp("decided_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  expires_at: timestamp("expires_at", { withTimezone: true }),
});

export type DraftRow = typeof drafts.$inferSelect;
export type NewDraft = typeof drafts.$inferInsert;
export type ApprovalPolicyRow = typeof approval_policies.$inferSelect;
export type ApprovalRequestRow = typeof approval_requests.$inferSelect;
