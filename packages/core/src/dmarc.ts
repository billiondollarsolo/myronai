/**
 * DMARC aggregate (rua) report parsing.
 *
 * Aggregate reports are gzip-compressed XML attachments mailed to the domain's
 * rua= address. This module parses the XML into a normalized shape for storage
 * in the dmarc_reports table. Forensic (ruf) reports are intentionally not
 * parsed — they're rare and contain PII; they remain as inbound mail.
 */
import { gunzipSync } from "node:zlib";

/** Max inflated DMARC report size (gzip bombs → null, no OOM). */
export const MAX_DMARC_INFLATED = 20 * 1024 * 1024;

export interface DmarcRecord {
  source_ip: string;
  count: number;
  policy_evaluated: {
    dkim: "pass" | "fail" | "none";
    spf: "pass" | "fail" | "none";
    disposition: "none" | "quarantine" | "reject";
  };
}

export interface ParsedDmarcReport {
  reporting_org: string;
  report_id: string;
  begin_date: Date;
  end_date: Date;
  policy_published: Record<string, unknown>;
  records: DmarcRecord[];
  total_messages: number;
  passed_spf: number;
  passed_dkim: number;
  failed: number;
}

/**
 * Parse a DMARC aggregate report. Accepts raw XML, gzipped XML, or a base64
 * string. Returns null if the content isn't a valid DMARC aggregate report.
 */
export function parseDmarcReport(input: Buffer | string): ParsedDmarcReport | null {
  let xml: string;
  try {
    const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
    // Detect gzip magic bytes 1f 8b
    const gzipped = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
    if (gzipped) {
      // A compressed blob larger than the inflate cap can't be a real report.
      if (buf.length > MAX_DMARC_INFLATED) return null;
      xml = gunzipSync(buf, { maxOutputLength: MAX_DMARC_INFLATED }).toString("utf8");
    } else {
      if (buf.length > MAX_DMARC_INFLATED) return null;
      xml = buf.toString("utf8");
    }
  } catch {
    return null;
  }

  // Lightweight regex extraction (avoid pulling in a full XML parser dep).
  // DMARC aggregate schema is stable; the elements below are guaranteed.
  const metaOrg = text(xml, "org_name");
  const reportId = text(xml, "report_id");
  const dateRange = xml.match(/<date_range><begin>(\d+)<\/begin><end>(\d+)<\/end><\/date_range>/);
  if (!dateRange) return null;
  const begin_date = new Date(Number(dateRange[1]) * 1000);
  const end_date = new Date(Number(dateRange[2]) * 1000);
  if (Number.isNaN(begin_date.getTime()) || Number.isNaN(end_date.getTime())) return null;

  const policyPublished = extractPolicy(xml);
  const records = extractRecords(xml);

  let passed_spf = 0;
  let passed_dkim = 0;
  let failed = 0;
  let total_messages = 0;
  for (const r of records) {
    total_messages += r.count;
    if (r.policy_evaluated.spf === "pass") passed_spf++;
    if (r.policy_evaluated.dkim === "pass") passed_dkim++;
    if (r.policy_evaluated.disposition !== "none") failed += r.count;
  }

  return {
    reporting_org: metaOrg,
    report_id: reportId,
    begin_date,
    end_date,
    policy_published: policyPublished,
    records,
    total_messages,
    passed_spf,
    passed_dkim,
    failed,
  };
}

function text(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1]!.trim() : "";
}

function extractPolicy(xml: string): Record<string, unknown> {
  const m = xml.match(/<policy_published>([\s\S]*?)<\/policy_published>/);
  if (!m) return {};
  const body = m[1]!;
  const fields = ["domain", "adkim", "aspf", "p", "sp", "pct", "fo"];
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = text(body, f);
    if (v) out[f] = v;
  }
  return out;
}

function extractRecords(xml: string): DmarcRecord[] {
  const recordMatches = xml.match(/<record>([\s\S]*?)<\/record>/g) ?? [];
  const records: DmarcRecord[] = [];
  for (const rec of recordMatches) {
    const sourceIp = text(rec, "source_ip");
    const count = Number(text(rec, "count")) || 0;
    const peSpf = text(rec, "spf").toLowerCase();
    const peDkim = text(rec, "dkim").toLowerCase();
    const disposition = text(rec, "disposition").toLowerCase();
    if (!sourceIp) continue;
    records.push({
      source_ip: sourceIp,
      count,
      policy_evaluated: {
        dkim: (peDkim === "pass" || peDkim === "fail" || peDkim === "none" ? peDkim : "none") as "pass" | "fail" | "none",
        spf: (peSpf === "pass" || peSpf === "fail" || peSpf === "none" ? peSpf : "none") as "pass" | "fail" | "none",
        disposition: (disposition === "quarantine" || disposition === "reject" ? disposition : "none") as "none" | "quarantine" | "reject",
      },
    });
  }
  return records;
}
