import { Resolver } from "node:dns/promises";
import { isPrivateIp, type ScanResult } from "@myronai/core";
import type { Scanner, ScanContext } from "./types.js";

/**
 * DNSBL cheap-gate scanner (spam plan Phase 3).
 *
 * Reverses the connecting IP and queries each configured DNSBL zone. A listing
 * (any A record) flags the message with a `dnsbl:<zone>` label; the score is the
 * number of zones that list the IP (more zones = stronger spam signal).
 *
 * The cheapest possible signal — a handful of DNS lookups on the client IP,
 * before any content scanner runs. Fail-open: a lookup that errors or times out
 * is treated as "not listed" (NXDOMAIN is the normal clean answer anyway), so a
 * DNS hiccup never blocks mail.
 *
 * Private/loopback IPs are skipped — DNSBLs only list public addresses, and dev
 * loopback mail must never be flagged. IPv6 is skipped too: reversal differs and
 * most public zones are IPv4-only (keeps the smallest correct diff).
 */
export class DnsblScanner implements Scanner {
  readonly name = "dnsbl";
  private readonly resolver: Resolver;

  constructor(private readonly zones: string[], resolver?: Resolver) {
    // Allow injecting a resolver for tests; default to a fresh one with a short
    // timeout so a slow zone can't stall ingest.
    this.resolver = resolver ?? new Resolver({ timeout: 3000, tries: 1 });
  }

  async scan(ctx: ScanContext): Promise<ScanResult> {
    const ip = ctx.ip;
    // No IP, private/loopback, or non-IPv4 → nothing to look up.
    if (!ip || isPrivateIp(ip) || !isIpv4(ip)) {
      return { verdict: null, scanner: this.name };
    }

    const query = reverseIpv4(ip);
    if (!query) return { verdict: null, scanner: this.name };

    // Query every zone; a resolve (any A record) means listed. Errors/NXDOMAIN
    // → not listed (fail-open).
    const results = await Promise.all(
      this.zones.map((zone) => this.isListed(`${query}.${zone}`)),
    );
    const hits = this.zones.filter((_, i) => results[i]);

    if (hits.length === 0) return { verdict: null, scanner: this.name };
    return {
      verdict: "spam",
      action: "flag",
      // Score = number of listing zones. A single low-quality zone is weak; the
      // reducer's tie-break rewards mail listed on several.
      score: hits.length,
      labels: hits.map((zone) => `dnsbl:${zone}`),
      scanner: this.name,
    };
  }

  /** True when the DNSBL name resolves to any A record. NXDOMAIN/error → false. */
  private async isListed(name: string): Promise<boolean> {
    try {
      const addrs = await this.resolver.resolve4(name);
      return addrs.length > 0;
    } catch {
      // NXDOMAIN (the clean case), timeout, SERVFAIL — all treated as not listed.
      return false;
    }
  }
}

function isIpv4(ip: string): boolean {
  // Unwrap IPv4-mapped IPv6 (::ffff:1.2.3.4) then check for dotted-quad shape.
  const v = ip.replace(/^::ffff:/i, "");
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v);
}

/** Reverse the octets of an IPv4 address: 1.2.3.4 -> 4.3.2.1 (DNSBL query form). */
function reverseIpv4(ip: string): string | null {
  const v = ip.replace(/^::ffff:/i, "");
  const octets = v.split(".");
  if (octets.length !== 4) return null;
  if (octets.some((o) => !/^\d{1,3}$/.test(o) || Number(o) > 255)) return null;
  return octets.reverse().join(".");
}
