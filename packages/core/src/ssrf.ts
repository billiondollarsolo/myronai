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
export function isPrivateIp(ip: string): boolean {
  const v = ip.replace(/^::ffff:/i, ""); // unwrap IPv4-mapped IPv6
  if (net.isIPv4(v)) {
    const [a, b] = v.split(".").map(Number);
    if (a === 10) return true;
    if (a === 127) return true; // loopback
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local incl. cloud metadata
    if (a === 172 && b! >= 16 && b! <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b! >= 64 && b! <= 127) return true; // CGNAT
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true; // loopback / unspecified
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
  if (lower.startsWith("fe80")) return true; // link-local
  return false;
}

export async function fetchSafely(
  rawUrl: string,
  opts: { maxBytes?: number; timeoutMs?: number } = {},
): Promise<{ buffer: Buffer; contentType: string }> {
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid attachment URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Attachment URL must be http(s)");
  }

  // Resolve the host; reject if any resolved address is private.
  const host = url.hostname;
  if (net.isIP(host) && isPrivateIp(host)) throw new Error("Attachment URL resolves to a private address");
  if (!net.isIP(host)) {
    const addrs = await lookup(host, { all: true });
    if (addrs.some((a) => isPrivateIp(a.address))) {
      throw new Error("Attachment URL resolves to a private address");
    }
  }

  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
  if (!res.ok) throw new Error(`Attachment fetch failed: ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len && len > maxBytes) throw new Error("Attachment exceeds size limit");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error("Attachment exceeds size limit");
  return { buffer: buf, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
}
