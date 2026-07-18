// Audit/event helpers shared by API and worker. Uses raw postgres (not the
// Drizzle db proxy) for robustness across cross-package imports.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _rawSql: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rawSql(): Promise<any> {
  if (!_rawSql) {
    const mod = await import("postgres");
    const postgres = mod.default;
    _rawSql = postgres(process.env.DATABASE_URL ?? "postgres://myronai:myronai@localhost:9550/myronai");
  }
  return _rawSql;
}

interface AuditParams {
  org_id: string;
  actor_type: "user" | "api_key" | "system";
  actor_id?: string | null;
  action: string;
  target_type?: string;
  target_id?: string;
  metadata?: Record<string, unknown>;
  ip?: string;
}

/** Metric counter for failed audit writes (process-local; operators scrape logs/metrics). */
let _auditFailures = 0;
export function auditFailureCount(): number {
  return _auditFailures;
}

/**
 * Pure predicate: is auditing configured to fail closed? When true, a failed
 * audit write for a privileged action propagates (rejects) so the caller can
 * abort the mutation's success response rather than silently losing the trail.
 * Reads env at call time; only "1"/"true" enable it (default: best-effort).
 */
export function auditFailClosed(): boolean {
  return process.env.AUDIT_FAIL_CLOSED === "1" || process.env.AUDIT_FAIL_CLOSED === "true";
}

/** Record a permanent audit event (admin actions, auth events). */
export async function recordAudit(params: AuditParams): Promise<void> {
  try {
    const sql = await rawSql();
    await sql`
      INSERT INTO audit_log (id, org_id, actor_type, actor_id, action, target_type, target_id, metadata, ip)
      VALUES (${'aud_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10)},
              ${params.org_id}, ${params.actor_type}, ${params.actor_id ?? null},
              ${params.action}, ${params.target_type ?? null}, ${params.target_id ?? null},
              ${JSON.stringify(params.metadata ?? {})}::jsonb, ${params.ip ?? null})
    `;
  } catch (e) {
    _auditFailures += 1;
    // Loud durable signal — do not silently swallow privileged-action audit loss.
    console.error(
      `[audit] recordAudit FAILED (count=${_auditFailures}):`,
      e instanceof Error ? e.message : e,
      { action: params.action, org_id: params.org_id, target_type: params.target_type, target_id: params.target_id },
    );
    // Re-throw only when explicitly requested (high-assurance paths can await + catch).
    if (auditFailClosed()) {
      throw e instanceof Error ? e : new Error(String(e));
    }
  }
}

/**
 * Convenience: record audit from a resolved principal.
 *
 * Returns a promise so SECURITY-CRITICAL call sites can `await` it and abort a
 * privileged mutation whose audit could not be written. Behavior by mode:
 *   - default (AUDIT_FAIL_CLOSED unset): ALWAYS resolves — a write failure is
 *     logged and swallowed, so existing non-awaiting callers are unaffected.
 *   - fail-closed (AUDIT_FAIL_CLOSED=1/true): REJECTS on write failure so an
 *     awaiting handler surfaces the error before returning success.
 *
 * @param writer injectable audit writer (defaults to {@link recordAudit}); the
 *   seam that keeps fail-closed propagation unit-testable without a database.
 */
export async function auditFromPrincipal(
  p: { org_id: string; type: "user" | "api_key"; id: string },
  action: string,
  target_type?: string,
  target_id?: string,
  metadata?: Record<string, unknown>,
  writer: (params: AuditParams) => Promise<void> = recordAudit,
): Promise<void> {
  try {
    await writer({
      org_id: p.org_id,
      actor_type: p.type === "user" ? "user" : "api_key",
      actor_id: p.id,
      action,
      target_type,
      target_id,
      metadata,
    });
  } catch (e) {
    console.error("[audit] auditFromPrincipal failed:", e instanceof Error ? e.message : e);
    // Propagate ONLY in fail-closed mode; default mode stays best-effort so
    // fire-and-forget callers never see a rejection.
    if (auditFailClosed()) {
      throw e instanceof Error ? e : new Error(String(e));
    }
  }
}

interface EventParams {
  org_id: string;
  category: "message" | "api_access";
  event_type: string;
  actor_type?: string;
  actor_id?: string;
  target_type?: string;
  target_id?: string;
  ip?: string;
  user_agent?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Record a high-volume event. Only writes if the org has the corresponding
 * setting enabled. Fire-and-forget.
 */
export async function recordEvent(params: EventParams): Promise<void> {
  try {
    const sql = await rawSql();
    // Check org settings
    const rows = await sql`SELECT settings FROM orgs WHERE id = ${params.org_id}`;
    const settings = (rows[0]?.settings ?? {}) as {
      audit?: { message_events_enabled?: boolean; api_access_log_enabled?: boolean };
    };

    if (params.category === "message" && !settings.audit?.message_events_enabled) return;
    if (params.category === "api_access" && !settings.audit?.api_access_log_enabled) return;

    await sql`
      INSERT INTO event_log (org_id, category, event_type, actor_type, actor_id, target_type, target_id, ip, user_agent, metadata)
      VALUES (${params.org_id}, ${params.category}, ${params.event_type},
              ${params.actor_type ?? null}, ${params.actor_id ?? null},
              ${params.target_type ?? null}, ${params.target_id ?? null},
              ${params.ip ?? null}, ${params.user_agent ?? null},
              ${JSON.stringify(params.metadata ?? {})}::jsonb)
    `;
  } catch (e) {
    console.error("[audit] recordEvent failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * Delete expired event_log rows based on org retention settings.
 * Called by the housekeeping worker on a recurring schedule.
 */
export async function cleanupExpiredEvents(): Promise<{ deleted: number }> {
  try {
    const sql = await rawSql();
    const orgs = await sql`SELECT id, settings FROM orgs`;
    let count = 0;

    for (const org of orgs) {
      const settings = (org.settings ?? {}) as {
        audit?: {
          message_event_retention_days?: number;
          api_access_retention_days?: number;
        };
      };
      const msgDays = settings.audit?.message_event_retention_days ?? 90;
      const apiDays = settings.audit?.api_access_retention_days ?? 30;

      await sql`DELETE FROM event_log WHERE org_id = ${org.id} AND category = 'message' AND created_at < now() - interval '${sql.unsafe(msgDays.toString())} days'`.catch(() => {});
      await sql`DELETE FROM event_log WHERE org_id = ${org.id} AND category = 'api_access' AND created_at < now() - interval '${sql.unsafe(apiDays.toString())} days'`.catch(() => {});
      count++;
    }

    return { deleted: count };
  } catch (e) {
    console.error("[audit] cleanupExpiredEvents failed:", e instanceof Error ? e.message : e);
    return { deleted: 0 };
  }
}
