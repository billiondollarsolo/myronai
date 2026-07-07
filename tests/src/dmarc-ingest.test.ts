import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { parseDmarcReport } from "@myronai/core";

/**
 * Verifies the DMARC ingest path: the same parseDmarcReport the ingest worker
 * calls on attachment content, exercised with both raw XML and gzipped input
 * (real DMARC reports arrive gzipped).
 */
describe("DMARC ingest path", () => {
  const SAMPLE_XML = `<?xml version="1.0"?>
<feedback>
  <version>1.0</version>
  <report_metadata>
    <org_name>google.com</org_name>
    <report_id>9999999</report_id>
    <date_range><begin>1700000000</begin><end>1700086400</end></date_range>
  </report_metadata>
  <policy_published>
    <domain>mail.example.com</domain>
    <adkim>r</adkim>
    <aspf>r</aspf>
    <p>quarantine</p>
    <pct>100</pct>
  </policy_published>
  <record>
    <row>
      <source_ip>192.0.2.1</source_ip>
      <count>42</count>
      <policy_evaluated>
        <disposition>none</disposition>
        <dkim>pass</dkim>
        <spf>pass</spf>
      </policy_evaluated>
    </row>
  </record>
  <record>
    <row>
      <source_ip>198.51.100.5</source_ip>
      <count>3</count>
      <policy_evaluated>
        <disposition>reject</disposition>
        <dkim>fail</dkim>
        <spf>fail</spf>
      </policy_evaluated>
    </row>
  </record>
</feedback>`;

  test("parses raw XML attachment (as mailparser delivers it)", () => {
    const report = parseDmarcReport(Buffer.from(SAMPLE_XML, "utf8"));
    assert.ok(report);
    assert.equal(report!.reporting_org, "google.com");
    assert.equal(report!.policy_published.domain, "mail.example.com");
    assert.equal(report!.total_messages, 45);
    assert.equal(report!.passed_spf, 1);
    assert.equal(report!.passed_dkim, 1);
    assert.equal(report!.failed, 3); // the 3 rejected messages
    assert.equal(report!.records.length, 2);
  });

  test("parses gzipped XML (real DMARC reports are gzipped)", () => {
    const gzipped = gzipSync(Buffer.from(SAMPLE_XML, "utf8"));
    const report = parseDmarcReport(gzipped);
    assert.ok(report, "should auto-detect and decompress gzip");
    assert.equal(report!.total_messages, 45);
    assert.equal(report!.reporting_org, "google.com");
  });

  test("RUA address detection heuristic (mirrors ingest worker)", () => {
    // The ingest worker's tryIngestDmarcReport checks recipient local-parts.
    const ruaAddresses = ["dmarc@mail.example.com", "rua@example.com", "dmarc-reports@x.com"];
    const nonRua = ["alice@example.com", "support@x.com"];
    for (const a of ruaAddresses) {
      const local = a.split("@")[0]?.toLowerCase();
      const isRua = local === "dmarc" || local === "dmarc_rua" || local === "rua" || local === "dmarc-reports";
      assert.ok(isRua, `${a} should be detected as RUA`);
    }
    for (const a of nonRua) {
      const local = a.split("@")[0]?.toLowerCase();
      const isRua = local === "dmarc" || local === "dmarc_rua" || local === "rua" || local === "dmarc-reports";
      assert.ok(!isRua, `${a} should NOT be detected as RUA`);
    }
  });
});
