import { integer, jsonb, pgTable, text, timestamp } from "./_helpers.js";
import { orgs } from "./org.js";

// ── dmarc_reports: parsed aggregate (rua) reports received for a domain ─────────
// One row per received aggregate report. Forensic (ruf) reports are not parsed
// (rarely sent by major providers; kept as raw inbound mail when present).
export const dmarc_reports = pgTable("dmarc_reports", {
  id: text("id").primaryKey(),
  org_id: text("org_id")
    .notNull()
    .references(() => orgs.id, { onDelete: "cascade" }),
  domain: text("domain").notNull(),
  // The reporting organization (e.g. google.com, yahoo-inc.com)
  reporting_org: text("reporting_org"),
  report_id: text("report_id"),
  begin_date: timestamp("begin_date", { withTimezone: true }),
  end_date: timestamp("end_date", { withTimezone: true }),
  policy_published: jsonb("policy_published").$type<Record<string, unknown>>(),
  // Aggregated counts
  total_messages: integer("total_messages").default(0).notNull(),
  passed_spf: integer("passed_spf").default(0).notNull(),
  passed_dkim: integer("passed_dkim").default(0).notNull(),
  failed: integer("failed").default(0).notNull(),
  // Raw rows from the XML <records> element (source_ip, counts, policy_evaluated)
  records: jsonb("records").$type<unknown[]>().default([]).notNull(),
  raw_xml_ref: text("raw_xml_ref"), // S3 storage key for the original report
  received_at: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
});

export type DmarcReportRow = typeof dmarc_reports.$inferSelect;
export type NewDmarcReport = typeof dmarc_reports.$inferInsert;
