import type { Context } from "hono";

/**
 * Parse and clamp pagination query params. Never returns NaN; always bounds
 * limit to [1, maxLimit] and offset to >= 0.
 */
export function parsePagination(
  c: Context,
  opts: { defLimit?: number; maxLimit?: number } = {},
): { limit: number; offset: number } {
  const defLimit = opts.defLimit ?? 50;
  const maxLimit = opts.maxLimit ?? 100;
  const rawLimit = Number(c.req.query("limit") ?? defLimit);
  const rawOffset = Number(c.req.query("offset") ?? 0);
  const limit = Math.min(Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : defLimit), maxLimit);
  const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);
  return { limit, offset };
}
