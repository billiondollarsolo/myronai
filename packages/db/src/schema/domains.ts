import { boolean, integer, jsonb, pgTable, text, timestamp } from "./_helpers.js";
import { orgs, users, pods } from "./org.js";

// ── domains ─────────────────────────────────────────────────────────────────
export const domains = pgTable("domains", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  // Pod (tenant) this domain belongs to. NULL = org-level (default pod).
  pod_id: text("pod_id").references(() => pods.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  dkim_selector: text("dkim_selector").default("myronai").notNull(),
  dkim_private_key: text("dkim_private_key"),
  dkim_public_key: text("dkim_public_key"),
  // DKIM rotation grace: previous selector stays active until rotation completes
  dkim_previous_selector: text("dkim_previous_selector"),
  dkim_previous_private_key: text("dkim_previous_private_key"),
  dkim_previous_public_key: text("dkim_previous_public_key"),
  dkim_rotated_at: timestamp("dkim_rotated_at", { withTimezone: true }),
  // Custom Return-Path / bounce domain (e.g. bounce.example.com)
  return_path_domain: text("return_path_domain"),
  spf_ok: boolean("spf_ok").default(false).notNull(),
  dkim_ok: boolean("dkim_ok").default(false).notNull(),
  dmarc_ok: boolean("dmarc_ok").default(false).notNull(),
  outbound_provider: text("outbound_provider", {
    enum: ["resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare", "log"],
  })
    .default("log")
    .notNull(),
  is_default: boolean("is_default").default(false).notNull(),
  // DNS verification tracking
  last_checked_at: timestamp("last_checked_at", { withTimezone: true }),
  dns_records: jsonb("dns_records")
    .$type<{
      spf?: { record: string | null; expected: string; matches: boolean };
      dkim?: { record: string | null; expected: string; matches: boolean };
      dmarc?: { record: string | null; expected: string; matches: boolean };
      mx?: { records: string[] };
    }>()
    .default({})
    .notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  catch_all_inbox_id: text("catch_all_inbox_id"),
});

// ── agents ──────────────────────────────────────────────────────────────────
export const agents = pgTable("agents", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  default_inbox_id: text("default_inbox_id"),
  status: text("status", { enum: ["active", "paused", "disabled"] })
    .default("active")
    .notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // service-account fields
  slug: text("slug"),
  avatar_color: text("avatar_color"),
  last_active_at: timestamp("last_active_at", { withTimezone: true }),
});

// ── api keys (hashed at rest; prefix stored for display) ────────────────────
export const api_keys = pgTable("api_keys", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  // Pod (tenant) this key is scoped to. NULL = org-level key (sees all pods).
  pod_id: text("pod_id").references(() => pods.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  key_hash: text("key_hash").notNull().unique(),
  prefix: text("prefix").notNull(), // e.g. "myronai_live_abc…"
  scopes: text("scopes").array().notNull().default([]),
  role: text("role"), // preset name if assigned via role
  inbox_ids: text("inbox_ids").array(), // null = all inboxes in org
  agent_id: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  last_used_at: timestamp("last_used_at", { withTimezone: true }),
  created_by: text("created_by"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  revoked_at: timestamp("revoked_at", { withTimezone: true }),
  // key enhancement fields
  fingerprint: text("fingerprint"),
  rate_limit_per_minute: integer("rate_limit_per_minute"),
  ip_allow_list: text("ip_allow_list").array(),
  rotated_from: text("rotated_from"),
});

// ── inboxes ─────────────────────────────────────────────────────────────────
export const inboxes = pgTable("inboxes", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  domain_id: text("domain_id")
    .notNull()
    .references(() => domains.id, { onDelete: "restrict" }),
  // Pod (tenant) this inbox belongs to. NULL = org-level (default pod).
  pod_id: text("pod_id").references(() => pods.id, { onDelete: "cascade" }),
  email_address: text("email_address").notNull().unique(),
  local_part: text("local_part").notNull(),
  agent_id: text("agent_id").references(() => agents.id, { onDelete: "set null" }),
  display_name: text("display_name"),
  forwarding_to: text("forwarding_to").array().notNull().default([]),
  allow_list: text("allow_list").array().notNull().default([]),
  block_list: text("block_list").array().notNull().default([]),
  retention_days: integer("retention_days"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // ── workspace mail columns ──
  user_id: text("user_id"),
  type: text("type", { enum: ["personal", "agent", "group", "shared"] })
    .default("shared")
    .notNull(),
  group_id: text("group_id"),
  is_catch_all: boolean("is_catch_all").default(false).notNull(),
  // Arbitrary key/value metadata for agent state tracking
  metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
});

export type InboxRow = typeof inboxes.$inferSelect;
export type NewInbox = typeof inboxes.$inferInsert;

// ── mailbox_aliases: one mailbox receives at multiple addresses ─────────────
export const mailbox_aliases = pgTable("mailbox_aliases", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  mailbox_id: text("mailbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  email_address: text("email_address").notNull().unique(),
  domain_id: text("domain_id")
    .notNull()
    .references(() => domains.id, { onDelete: "restrict" }),
  type: text("type", { enum: ["primary", "alias"] }).default("alias").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MailboxAliasRow = typeof mailbox_aliases.$inferSelect;

// ── mail_groups: distribution lists + shared mailboxes ──────────────────────
export const mail_groups = pgTable("mail_groups", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mailbox_id: text("mailbox_id")
    .notNull()
    .references(() => inboxes.id, { onDelete: "cascade" }),
  distribution_mode: text("distribution_mode", { enum: ["shared", "forward", "both"] })
    .default("shared")
    .notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MailGroupRow = typeof mail_groups.$inferSelect;

// ── mail_group_members ──────────────────────────────────────────────────────
export const mail_group_members = pgTable("mail_group_members", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  group_id: text("group_id")
    .notNull()
    .references(() => mail_groups.id, { onDelete: "cascade" }),
  user_id: text("user_id"),
  mailbox_id: text("mailbox_id"),
  role: text("role", { enum: ["member", "manager"] }).default("member").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type MailGroupMemberRow = typeof mail_group_members.$inferSelect;

// ── user_agent_roles: per-agent assignments (the scoping join) ──────────────
// A member's visible inboxes = personal inboxes (agent_id IS NULL) ∪ inboxes
// for agents they have a row here. agent_admin/approver also gate approvals.
export const user_agent_roles = pgTable("user_agent_roles", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  user_id: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  agent_id: text("agent_id")
    .notNull()
    .references(() => agents.id, { onDelete: "cascade" }),
  role: text("role", { enum: ["agent_admin", "approver", "viewer"] })
    .default("viewer")
    .notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type UserAgentRoleRow = typeof user_agent_roles.$inferSelect;
