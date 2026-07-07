import type { Scanner } from "./types.js";
import { RspamdScanner } from "./rspamd.js";
import { ClamavScanner } from "./clamav.js";
import { EmbeddingScanner } from "./embedding.js";
import { DnsblScanner } from "./dnsbl.js";
import { LlmScanner } from "./llm.js";

/**
 * Resolve the enabled inbound scanners from SPAM_SCANNERS (comma-separated,
 * ordered). Default is none — an empty list means today's behavior (auth only).
 *
 * Back-compat: if SPAM_SCANNERS is unset but RSPAMD_URL is set, Rspamd is
 * enabled — the old single-scanner behavior, so existing installs keep working.
 *
 * Unknown/misconfigured names are skipped with a warning (fail-open: a bad
 * scanner name must never block mail).
 *
 * ponytail: rebuilt per call — a scanner is a tiny fetch wrapper, no pool to
 * cache. Add memoization if a future scanner holds an expensive connection.
 */
export function getScanners(): Scanner[] {
  const configured = process.env.SPAM_SCANNERS?.trim();
  const names = configured
    ? configured.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    : process.env.RSPAMD_URL
      ? ["rspamd"]
      : [];
  return names.map(createScanner).filter((s): s is Scanner => s !== null);
}

function createScanner(name: string): Scanner | null {
  switch (name) {
    case "rspamd": {
      const url = process.env.RSPAMD_URL;
      if (!url) {
        console.warn("[scanners] 'rspamd' enabled but RSPAMD_URL is unset; skipping");
        return null;
      }
      return new RspamdScanner(url);
    }
    case "clamav": {
      const host = process.env.CLAMAV_HOST;
      if (!host) {
        console.warn("[scanners] 'clamav' enabled but CLAMAV_HOST is unset; skipping");
        return null;
      }
      const port = process.env.CLAMAV_PORT ? Number(process.env.CLAMAV_PORT) : 3310;
      return new ClamavScanner(host, port);
    }
    case "embedding": {
      // No env gate: the scanner self-gates on embeddingsEnabled() (provider
      // configured) and cold-start (needs a labeled corpus). It lazily imports
      // db + embed internally, so the registry stays env-driven and cheap.
      return new EmbeddingScanner();
    }
    case "dnsbl": {
      const zones = process.env.SPAM_DNSBLS?.split(",")
        .map((z) => z.trim())
        .filter(Boolean);
      if (!zones || zones.length === 0) {
        console.warn("[scanners] 'dnsbl' enabled but SPAM_DNSBLS is unset/empty; skipping");
        return null;
      }
      return new DnsblScanner(zones);
    }
    case "llm": {
      // No env gate here beyond the name: the scanner self-gates on
      // SPAM_LLM_ENABLED + an Anthropic API key, and short-circuits cheaply.
      return new LlmScanner();
    }
    default:
      console.warn(`[scanners] unknown scanner '${name}'; skipping`);
      return null;
  }
}
