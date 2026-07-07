/**
 * SRS (Sender Rewriting Scheme) — rewrites the envelope-from of forwarded mail
 * so it passes SPF at the final recipient, while still allowing bounces to
 * return to the original sender.
 *
 * Implements the SRS0 (initial hop) and SRS1 (subsequent hop) formats from
 * draft-marbut-srs-00. HMAC-authenticated with an org secret to prevent
 * forgery. The hash is base32-style over the originating host and local-part.
 *
 * Usage: when the outbound worker forwards a message, set the envelope-from to
 * srs0Encode(origFrom, bouncerDomain). Inbound: detect "bounce" local-parts
 * via srsIsBounce() and decode with srs0Decode() to attribute the bounce.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

function hmac(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url").slice(0, 8);
}

const B32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** Encode bytes as lowercase base32 (no padding) — SRS uses a compact form. */
function b32encode(input: string): string {
  const buf = Buffer.from(input, "utf8");
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += B32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function b32decode(input: string): string {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of input.toLowerCase()) {
    const idx = B32_ALPHABET.indexOf(c);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out).toString("utf8");
}

/** Split an address into {local, host}. Returns null on malformed input. */
function splitAddr(addr: string): { local: string; host: string } | null {
  const at = addr.lastIndexOf("@");
  if (at < 1) return null;
  return { local: addr.slice(0, at), host: addr.slice(at + 1) };
}

function constantTimeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

const TIMESTAMP_BASE = new Date("2000-01-01T00:00:00Z").getTime();

/** Days since the SRS epoch (YYYY-01-01). Used as a 2-char time tag. */
function timeTag(date = new Date()): string {
  const days = Math.floor((date.getTime() - TIMESTAMP_BASE) / 86_400_000);
  // 2-char base36 representation; wraps every ~3.3 years.
  return days.toString(36).slice(-2).padStart(2, "0").toLowerCase();
}

function validTimeTag(tag: string): boolean {
  const cur = parseInt(timeTag(), 36);
  const given = parseInt(tag, 36);
  // Allow up to a ~1-year window (1000 days) before rejecting as stale.
  return Number.isFinite(given) && cur - given >= 0 && cur - given < 1000;
}

export interface SrsConfig {
  /** The bouncer domain — e.g. "srs.example.com". Rewritten addresses live here. */
  bouncerDomain: string;
  /** HMAC secret. Must be stable across restarts. */
  secret: string;
}

export interface Srs0Envelope {
  format: "SRS0";
  tag: string;
  hash: string;
  origHost: string;
  origLocal: string;
}

export interface Srs1Envelope {
  format: "SRS1";
  tag: string;
  hash: string;
  forwarder: string;
  // The remainder after the forwarder is itself an SRS0 address.
  srs0: string;
}

/** Encode an original from-address into an SRS0 bouncer address. */
export function srs0Encode(origFrom: string, bouncerDomain: string, secret: string): string {
  const parts = splitAddr(origFrom);
  if (!parts) return origFrom;
  const tag = timeTag();
  const payload = `${tag}+${parts.host}+${parts.local}`;
  const hash = hmac(secret, payload);
  return `srs0=${hash}+${tag}+${parts.host}+=${parts.local}@${bouncerDomain}`;
}

/** Try to parse an address as SRS0; returns null if it is not SRS0. */
export function srs0Parse(addr: string, secret: string): Srs0Envelope | null {
  const parts = splitAddr(addr);
  if (!parts) return null;
  // Our encode format: srs0=<hash>+<tag>+<host>+=<local>@<bouncerDomain>
  // Hash is base64url (may contain - and _), tag/host/local are address-safe.
  const m = parts.local.match(/^srs0=([A-Za-z0-9_-]+)\+([0-9a-z]+)\+([0-9a-z.-]+)\+=(.+)$/i);
  if (!m) return null;
  const [, h, t, host, local] = m;
  const payload = `${t}+${host}+${local}`;
  if (!constantTimeEq(hmac(secret, payload), h!)) return null;
  if (!validTimeTag(t!)) return null;
  return { format: "SRS0", tag: t!, hash: h!, origHost: host!, origLocal: local! };
}

/** Reconstruct the original address from a parsed SRS0 envelope. */
export function srs0Restore(env: Srs0Envelope): string {
  return `${env.origLocal}@${env.origHost}`;
}

/** Is this address an SRS0 / SRS1 bouncer address on the given domain? */
export function srsIsBounce(addr: string, bouncerDomain?: string): boolean {
  const parts = splitAddr(addr);
  if (!parts) return false;
  if (bouncerDomain && parts.host.toLowerCase() !== bouncerDomain.toLowerCase()) return false;
  return /^srs[01]=?/i.test(parts.local);
}

/**
 * Encode an already-SRS1 or SRS0 address as a new SRS1 hop (for chained
 * forwarding). Plain addresses are encoded as SRS0.
 */
export function srsForward(addr: string, bouncerDomain: string, secret: string): string {
  const parts = splitAddr(addr);
  if (!parts) return addr;
  // If the inbound mail is already SRS0, wrap as SRS1.
  const srs0 = /^srs0=?/i.test(parts.local);
  if (srs0) {
    const tag = timeTag();
    // forwarder = our host (the previous-hop SRS0 lives after our hash).
    const hash = hmac(secret, `${tag}+${parts.local}+${parts.host}`);
    return `srs1=${hash}+${tag}+${parts.host}+${parts.local}@${bouncerDomain}`;
  }
  return srs0Encode(addr, bouncerDomain, secret);
}

export { b32encode, b32decode };
