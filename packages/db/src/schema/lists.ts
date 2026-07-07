import { pgTable, text, timestamp, uniqueIndex } from "./_helpers.js";
import { inboxes } from "./domains.js";
import { orgs } from "./org.js";

/**
 * Directional allow/block lists. Controls who an inbox (or the whole org) may
 * send to, receive from, or reply to. inbox_id NULL = org-wide.
 *
 * `entry` is an email address or a bare domain; `entry_type` is derived on
 * insert (contains '@' → email, else domain).
 */
export const list_entries = pgTable(
  "list_entries",
  {
    id: text("id").primaryKey(),
    org_id: text("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    inbox_id: text("inbox_id").references(() => inboxes.id, { onDelete: "cascade" }),
    direction: text("direction", { enum: ["send", "receive", "reply"] }).notNull(),
    type: text("type", { enum: ["allow", "block"] }).notNull(),
    entry: text("entry").notNull(),
    entry_type: text("entry_type", { enum: ["email", "domain"] }).notNull(),
    reason: text("reason"),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    uniq: uniqueIndex("uniq_list_entry").on(t.org_id, t.inbox_id, t.direction, t.type, t.entry),
  }),
);

export type ListEntryRow = typeof list_entries.$inferSelect;
