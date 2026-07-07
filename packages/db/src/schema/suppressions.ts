import { pgTable, text, timestamp } from "./_helpers.js";
import { orgs } from "./org.js";

// ── suppressions: recipients we will not send to (hard bounce / complaint / manual) ──
// Enforced by the outbound worker before send (see packages/core/src/suppressions.ts).
// Rows are append-only; "active" = expires_at IS NULL OR expires_at > now().
export const suppressions = pgTable("suppressions", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  recipient_email: text("recipient_email").notNull(),
  reason: text("reason", { enum: ["hard_bounce", "soft_bounce", "complaint", "manual", "spam"] }).notNull(),
  provider: text("provider"), // which feedback loop reported it (ses/resend/...)
  provider_message_id: text("provider_message_id"),
  bounce_type: text("bounce_type"), // "permanent" / "transient"
  diagnostic_code: text("diagnostic_code"),
  source: text("source", { enum: ["provider", "manual", "import"] }).default("provider").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  // null = permanent; a timestamp = suppress only until then (soft-bounce cooldown)
  expires_at: timestamp("expires_at", { withTimezone: true }),
});

export type SuppressionRow = typeof suppressions.$inferSelect;
export type NewSuppression = typeof suppressions.$inferInsert;
