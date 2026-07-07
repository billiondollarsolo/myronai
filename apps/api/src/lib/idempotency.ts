import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { hashString } from "@myronai/config";
import type { AuthPrincipal } from "./auth.js";

const TTL_HOURS = 24;

/**
 * Idempotency support. Looks up a prior response for the same
 * (principal, Idempotency-Key); if found, replays it. Otherwise returns null
 * and the route should `recordIdempotent(...)` after computing its response.
 */
export async function lookupIdempotent(
  principal: AuthPrincipal,
  clientId: string,
): Promise<{ status: number; body: unknown } | null> {
  const keyHash = hashString(`${principal.id}:${clientId}`);
  const rows = await db
    .select()
    .from(schema.idempotency_records)
    .where(
      and(
        eq(schema.idempotency_records.key_hash, keyHash),
        gt(schema.idempotency_records.expires_at, new Date()),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return { status: row.response_status, body: row.response_body };
}

export async function recordIdempotent(
  principal: AuthPrincipal,
  clientId: string,
  requestPath: string,
  status: number,
  body: unknown,
): Promise<void> {
  const keyHash = hashString(`${principal.id}:${clientId}`);
  const expiresAt = new Date(Date.now() + TTL_HOURS * 3600_000);
  await db
    .insert(schema.idempotency_records)
    .values({
      id: `idem_${keyHash.slice(0, 24)}`,
      org_id: principal.org_id,
      key_hash: keyHash,
      client_id: clientId,
      request_path: requestPath,
      response_status: status,
      response_body: body as Record<string, unknown>,
      expires_at: expiresAt,
    })
    .onConflictDoNothing();
}
