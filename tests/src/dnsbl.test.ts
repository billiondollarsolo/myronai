import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

/**
 * Unit tests for the DNSBL cheap-gate scanner (spam plan Phase 3).
 *
 * The scanner lives in apps/worker (a sibling package that isn't a declared
 * dependency), so we load it at runtime through a computed specifier — tsc
 * treats it as `any` and doesn't pull worker source into the tests program,
 * while tsx executes the real implementation. Same convention as chain.test.ts.
 *
 * A fake node:dns Resolver is injected via the scanner's constructor so no live
 * DNS runs in CI: listed IP → flag, clean IP → null, private IP → skipped.
 *
 * Runs as part of `pnpm --filter @myronai/tests test:unit` (imported by unit.ts).
 */

interface ScanResult {
  verdict: "spam" | "virus" | null;
  score?: number;
  action?: "reject" | "flag";
  labels?: string[];
  scanner: string;
}
interface Scanner {
  readonly name: string;
  scan(ctx: {
    raw: Buffer;
    from: string;
    ip?: string;
    helo?: string;
    subject?: string;
    text?: string | null;
    org_id?: string;
  }): Promise<ScanResult>;
}
interface DnsblModule {
  DnsblScanner: new (zones: string[], resolver?: unknown) => Scanner;
}

const DNSBL_SPEC = "../../apps/worker/src/lib/scanners/dnsbl.js";
let mod: DnsblModule;
before(async () => {
  mod = (await import(DNSBL_SPEC)) as unknown as DnsblModule;
});

/**
 * Fake Resolver mimicking node:dns/promises Resolver#resolve4. `listed` is the
 * set of DNSBL query names (e.g. "4.3.2.1.zen.example") that should resolve;
 * anything else rejects like NXDOMAIN.
 */
function fakeResolver(listed: Set<string>): { resolve4(name: string): Promise<string[]> } {
  return {
    async resolve4(name: string): Promise<string[]> {
      if (listed.has(name)) return ["127.0.0.2"];
      const err = new Error("ENOTFOUND") as Error & { code: string };
      err.code = "ENOTFOUND";
      throw err;
    },
  };
}

const baseCtx = { raw: Buffer.from(""), from: "spammer@evil.example" };

describe("dnsbl scanner", () => {
  test("listed IP → spam flag with dnsbl:<zone> labels + score = zone count", async () => {
    // 8.8.8.8 reversed is 8.8.8.8; listed on both zones.
    const resolver = fakeResolver(
      new Set(["8.8.8.8.zen.example", "8.8.8.8.bl.example"]),
    );
    const scanner = new mod.DnsblScanner(["zen.example", "bl.example"], resolver);

    const r = await scanner.scan({ ...baseCtx, ip: "8.8.8.8" });

    assert.equal(r.verdict, "spam");
    assert.equal(r.action, "flag");
    assert.equal(r.score, 2, "score = number of listing zones");
    assert.deepEqual(r.labels?.sort(), ["dnsbl:bl.example", "dnsbl:zen.example"]);
    assert.equal(r.scanner, "dnsbl");
  });

  test("listed on one of two zones → score 1, single label", async () => {
    const resolver = fakeResolver(new Set(["1.1.1.1.zen.example"]));
    const scanner = new mod.DnsblScanner(["zen.example", "bl.example"], resolver);

    const r = await scanner.scan({ ...baseCtx, ip: "1.1.1.1" });

    assert.equal(r.verdict, "spam");
    assert.equal(r.score, 1);
    assert.deepEqual(r.labels, ["dnsbl:zen.example"]);
  });

  test("clean IP (no zone lists it) → null", async () => {
    const resolver = fakeResolver(new Set()); // nothing listed
    const scanner = new mod.DnsblScanner(["zen.example"], resolver);

    const r = await scanner.scan({ ...baseCtx, ip: "93.184.216.34" });

    assert.equal(r.verdict, null);
    assert.equal(r.scanner, "dnsbl");
  });

  test("private/loopback IP → skipped without any lookup", async () => {
    let queried = 0;
    const resolver = {
      async resolve4(): Promise<string[]> {
        queried += 1;
        return ["127.0.0.2"];
      },
    };
    const scanner = new mod.DnsblScanner(["zen.example"], resolver);

    for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "::1"]) {
      const r = await scanner.scan({ ...baseCtx, ip });
      assert.equal(r.verdict, null, `${ip} should be skipped`);
    }
    assert.equal(queried, 0, "private IPs must not trigger a DNS lookup");
  });

  test("missing IP → null (nothing to query)", async () => {
    const resolver = fakeResolver(new Set());
    const scanner = new mod.DnsblScanner(["zen.example"], resolver);
    const r = await scanner.scan({ ...baseCtx, ip: undefined });
    assert.equal(r.verdict, null);
  });

  test("fail-open: a resolver that throws unexpectedly → clean, never rejects", async () => {
    const resolver = {
      async resolve4(): Promise<string[]> {
        throw new Error("SERVFAIL");
      },
    };
    const scanner = new mod.DnsblScanner(["zen.example"], resolver);
    const r = await scanner.scan({ ...baseCtx, ip: "8.8.8.8" });
    assert.equal(r.verdict, null);
  });

  test("IPv4-mapped IPv6 public address is reversed and queried", async () => {
    const resolver = fakeResolver(new Set(["4.3.2.1.zen.example"]));
    const scanner = new mod.DnsblScanner(["zen.example"], resolver);
    const r = await scanner.scan({ ...baseCtx, ip: "::ffff:1.2.3.4" });
    assert.equal(r.verdict, "spam");
    assert.deepEqual(r.labels, ["dnsbl:zen.example"]);
  });
});
