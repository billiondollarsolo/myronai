import { lookup } from "node:dns/promises";
import net from "node:net";

/**
 * SSRF guard for server-side URL fetches (e.g. attachment `url`).
 *
 * `isPrivateIp` is pure and unit-tested; `fetchSafely` resolves the host and
 * refuses to fetch anything that resolves to a private/loopback/link-local
 * address, so a caller can't make the server hit internal services or cloud
 * metadata endpoints (169.254.169.254).
 */

/** True if a.b.c.d is private / loopback / link-local / CGNAT. */
function isPrivateV4(a: number, b: number): boolean {
  if (a === 10) return true;
  if (a === 127) return true; // loopback
  if (a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

/**
 * Unwrap IPv4-mapped IPv6 to a dotted quad when possible.
 * Handles:
 *   - ::ffff:127.0.0.1
 *   - 0:0:0:0:0:ffff:127.0.0.1
 *   - ::ffff:7f00:1  (hex form of 127.0.0.1)
 *   - [bracketed] forms
 */
export function unwrapIpv4Mapped(ip: string): string | null {
  let raw = ip.trim().toLowerCase();
  if (raw.startsWith("[") && raw.endsWith("]")) raw = raw.slice(1, -1);

  // Dotted-quad mapped: ::ffff:a.b.c.d or (0:)*ffff:a.b.c.d
  const dotted =
    raw.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/) ??
    raw.match(/^(?:0:)*ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted) return dotted[1]!;

  // Hex mapped: ::ffff:HHHH:HHHH or expanded (0:)*ffff:HHHH:HHHH
  const hex =
    raw.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) ??
    raw.match(/^(?:0:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1]!, 16);
    const lo = parseInt(hex[2]!, 16);
    if (Number.isNaN(hi) || Number.isNaN(lo)) return null;
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return null;
}

export function isPrivateIp(ip: string): boolean {
  let raw = ip.trim().toLowerCase();
  if (raw.startsWith("[") && raw.endsWith("]")) raw = raw.slice(1, -1);

  const mapped = unwrapIpv4Mapped(raw);
  const candidate = mapped ?? raw;

  if (net.isIPv4(candidate) || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(candidate)) {
    const parts = candidate.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      // fall through to IPv6 checks on original
    } else {
      return isPrivateV4(parts[0]!, parts[1]!);
    }
  }

  // IPv6-only checks — require ":" so hostnames like fcm.example.com are never
  // treated as ULA (fc*/fd*/fe80* prefixes only apply to IPv6 literals).
  if (!raw.includes(":")) return false;
  if (raw === "::1" || raw === "::") return true; // loopback / unspecified
  if (raw.startsWith("fc") || raw.startsWith("fd")) return true; // ULA
  if (raw.startsWith("fe80")) return true; // link-local
  return false;
}

/**
 * Resolve a URL and reject private/loopback/link-local/metadata destinations.
 * Shared by attachment fetches and webhook delivery (POST callers need the
 * guard without the GET body machinery of `fetchSafely`).
 */
export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL must be http(s)");
  }

  // Some runtimes leave brackets on IPv6 hostnames — strip before isIP/private checks.
  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);

  // Block well-known local hostnames even when DNS is not available in tests.
  if (host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal") {
    throw new Error("URL resolves to a private address");
  }
  // Literal IP (v4, v6, or IPv4-mapped) — check without DNS.
  if (net.isIP(host) || unwrapIpv4Mapped(host)) {
    if (isPrivateIp(host)) throw new Error("URL resolves to a private address");
    return url;
  }
  const addrs = await lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error("URL resolves to a private address");
  }
  return url;
}

export async function fetchSafely(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<{ buffer: Buffer; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
  const url = await assertPublicUrl(rawUrl);

  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
  if (!res.ok) throw new Error(`Attachment fetch failed: ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len && len > maxBytes) throw new Error("Attachment exceeds size limit");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error("Attachment exceeds size limit");
  return { buffer: buf, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
}
