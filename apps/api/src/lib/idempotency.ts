import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { hashString } from "@myronai/config";
import type { AuthPrincipal } from "./auth.js";

const TTL_HOURS = 24;

export interface IdempotencyScope {
  method: string;
  path: string;
  body?: unknown;
}

export interface IdempotencyRowLike {
  request_path: string;
  response_status: number;
  response_body: unknown;
}

/** Hash of the request body for conflict detection (exported for unit tests). */
export function bodyHash(body: unknown): string {
  if (body === undefined) return "";
  try {
    return hashString(JSON.stringify(body));
  } catch {
    return hashString(String(body));
  }
}

/** Principal-scoped hash of the client Idempotency-Key. */
export function clientKeyHash(principalId: string, clientId: string): string {
  return hashString(`${principalId}:${clientId}`);
}

export function encodeRequestPath(scope: IdempotencyScope): string {
  return `${scope.method.toUpperCase()} ${scope.path}|${bodyHash(scope.body)}`;
}

/**
 * Pure evaluation of a stored idempotency row against a new request scope.
 * Exported so unit tests drive the real conflict/replay logic without Postgres.
 *
 * - null row → null (caller should reserve + execute)
 * - same method+path+body + completed response → replay
 * - same method+path+body + pending (status 0) → "conflict" (in-flight)
 * - different method/path/body → "conflict" (409, never silent drop)
 */
export function evaluateIdempotentRecord(
  row: IdempotencyRowLike | null | undefined,
  scope: IdempotencyScope,
): { status: number; body: unknown } | "conflict" | null {
  if (!row) return null;

  const expectedPath = encodeRequestPath(scope);
  const stored = String(row.request_path ?? "");
  // Distinct method/path/body → conflict (never silent drop / wrong replay).
  if (stored !== expectedPath) {
    return "conflict";
  }
  // Pending reservation with no completed response — treat as in-flight conflict.
  if (row.response_status === 0) {
    return "conflict";
  }
  return { status: row.response_status, body: row.response_body };
}

/**
 * Lookup a prior response for (principal, Idempotency-Key).
 *
 * - Same method+path+body → replay stored response
 * - Same key but different method/path/body → "conflict" (caller returns 409)
 * - No record → null (caller should reserve then execute)
 */
export async function lookupIdempotent(
  principal: AuthPrincipal,
  clientId: string,
  scope: IdempotencyScope,
): Promise<{ status: number; body: unknown } | "conflict" | null> {
  const keyHash = clientKeyHash(principal.id, clientId);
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
  return evaluateIdempotentRecord(
    {
      request_path: row.request_path,
      response_status: row.response_status,
      response_body: row.response_body,
    },
    scope,
  );
}

/**
 * Reserve then complete: insert a pending row up front (onConflictDoNothing on PK).
 * Returns true if this caller owns the reservation, false if another already holds it.
 */
export async function reserveIdempotent(
  principal: AuthPrincipal,
  clientId: string,
  scope: IdempotencyScope,
): Promise<boolean> {
  const keyHash = clientKeyHash(principal.id, clientId);
  const expiresAt = new Date(Date.now() + TTL_HOURS * 3600_000);
  const requestPath = encodeRequestPath(scope);
  const inserted = await db
    .insert(schema.idempotency_records)
    .values({
      id: `idem_${keyHash.slice(0, 24)}`,
      org_id: principal.org_id,
      key_hash: keyHash,
      client_id: clientId,
      request_path: requestPath,
      response_status: 0,
      response_body: {},
      expires_at: expiresAt,
    })
    .onConflictDoNothing()
    .returning({ id: schema.idempotency_records.id });
  return inserted.length > 0;
}

/**
 * Lookup-or-reserve gate for mutating routes.
 * Returns:
 *   - { kind: "replay", status, body } — return the prior response
 *   - { kind: "conflict" } — 409 (different body or in-flight)
 *   - { kind: "execute" } — this caller holds the reservation; run side effects then record
 */
export async function beginIdempotent(
  principal: AuthPrincipal,
  clientId: string,
  scope: IdempotencyScope,
): Promise<
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict" }
  | { kind: "execute" }
> {
  const prior = await lookupIdempotent(principal, clientId, scope);
  if (prior === "conflict") return { kind: "conflict" };
  if (prior) return { kind: "replay", status: prior.status, body: prior.body };

  const reserved = await reserveIdempotent(principal, clientId, scope);
  if (reserved) return { kind: "execute" };

  // Lost the race: re-lookup. Another worker either completed or holds pending.
  const again = await lookupIdempotent(principal, clientId, scope);
  if (again === "conflict") return { kind: "conflict" };
  if (again) return { kind: "replay", status: again.status, body: again.body };
  return { kind: "conflict" };
}

export async function recordIdempotent(
  principal: AuthPrincipal,
  clientId: string,
  scope: IdempotencyScope,
  status: number,
  body: unknown,
): Promise<void> {
  const keyHash = clientKeyHash(principal.id, clientId);
  const expiresAt = new Date(Date.now() + TTL_HOURS * 3600_000);
  const requestPath = encodeRequestPath(scope);
  // Upsert the completed response (covers both reserved-pending and legacy insert-after paths).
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
  // If a pending row already exists, update it to the completed response.
  await db
    .update(schema.idempotency_records)
    .set({
      response_status: status,
      response_body: body as Record<string, unknown>,
      request_path: requestPath,
      expires_at: expiresAt,
    })
    .where(eq(schema.idempotency_records.key_hash, keyHash));
}
