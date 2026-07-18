import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "node:http";
import { createRedis } from "@myronai/queue";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { hashString } from "@myronai/config";
import { computeVisibleInboxIds } from "./auth.js";
import type { GlobalRole } from "@myronai/contracts";

/**
 * WebSocket stream server. Authenticates via a short-lived signed ticket in
 * the query string: `?ticket=<api_key>` OR `?session=<session_token>`.
 *
 * Subscribes the connection to its inbox/org Redis pub/sub channels and
 * forwards events to the client. Works behind NAT (client dials out).
 */
export function attachWebSocket(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== "/v1/stream") {
      socket.destroy();
      return;
    }
    const apiKey = url.searchParams.get("ticket");
    const session = url.searchParams.get("session");
    if (!apiKey && !session) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // Buffer any messages that arrive before auth completes (the client may
      // send `subscribe` immediately on open, before wireUp attaches its
      // handler). These are replayed once wired up.
      const early: string[] = [];
      const buffer = (d: import("ws").RawData) => early.push(d.toString());
      ws.on("message", buffer);
      void authorize(ws, apiKey, session).then((ok) => {
        ws.off("message", buffer);
        if (!ok) {
          ws.close(4001, "unauthorized");
        } else {
          wireUp(ws, apiKey ? { kind: "key", value: apiKey } : { kind: "session", value: session! }, early);
        }
      });
    });
  });

  return wss;
}

/** Exported for unit tests. */
export async function authorize(
  _ws: WebSocket | null,
  apiKey: string | null,
  session: string | null,
): Promise<boolean> {
  if (apiKey) {
    const keyHash = hashString(apiKey);
    const rows = await db.select().from(schema.api_keys).where(eq(schema.api_keys.key_hash, keyHash)).limit(1);
    const row = rows[0];
    if (!row || row.revoked_at) return false;
    // Mirror HTTP resolveApiKey: reject expired keys.
    if (row.expires_at && row.expires_at < new Date()) return false;
    return true;
  }
  if (session) {
    const rows = await db.select().from(schema.sessions).where(eq(schema.sessions.token, session)).limit(1);
    const row = rows[0];
    return !!row && !!row.expiresAt && row.expiresAt > new Date();
  }
  return false;
}

const DEFAULT_EXCLUDED = new Set([
  "message.received.spam",
  "message.received.blocked",
  "message.received.unauthenticated",
]);

/**
 * Pure authorization decision for `subscribe(inbox:<id>)`. Enforced for EVERY
 * principal — including admin/owner sessions and org-wide API keys whose
 * `inboxIds` and `podInboxSet` are BOTH null — so a socket can never subscribe
 * to an inbox in another org (cross-org live-mail leak).
 *
 * Fail closed: reject when the connection's org can't be resolved, when the
 * inbox's org can't be resolved (unknown/missing inbox → `inboxOrgId` null),
 * or when it doesn't match the connection's org. The `inboxIds` (restricted
 * principal) and `podInboxSet` (pod-scoped principal) allow-lists are applied
 * unchanged on top of the org boundary.
 *
 * Exported for unit tests (tests/src/ws-isolation.test.ts).
 */
export function canSubscribeInbox(
  conn: { orgId: string | null; inboxIds: string[] | null; podInboxSet: Set<string> | null },
  inbox: { inboxId: string; inboxOrgId: string | null | undefined; inboxPodId?: string | null },
): boolean {
  // Org boundary — applies to all principals. Fail closed on unknown org.
  if (!conn.orgId || !inbox.inboxOrgId || inbox.inboxOrgId !== conn.orgId) return false;
  // Restricted principal: only its explicit allow-list of inbox ids.
  if (conn.inboxIds !== null && !conn.inboxIds.includes(inbox.inboxId)) return false;
  // Pod-scoped principal: only inboxes within its pod.
  if (conn.podInboxSet !== null && !conn.podInboxSet.has(inbox.inboxId)) return false;
  return true;
}

function wireUp(ws: WebSocket, cred: { kind: "key" | "session"; value: string }, early: string[] = []) {
  // Per-connection Redis subscription for fan-out
  const sub = createRedis();
  let inboxIds: string[] | null = null;
  let orgId: string | null = null;
  // Pod (tenant) scope for pod-scoped keys: only these inboxes' events may be seen.
  let podInboxSet: Set<string> | null = null;
  // null = all events (minus the default-excluded verdict events); otherwise an
  // explicit allow-list of event types the client subscribed to.
  let eventTypes: Set<string> | null = null;
  // Cache the DB-resolved org/pod per inbox id so the org-boundary check on
  // subscribe costs at most one lookup per distinct inbox on this connection.
  // `null` = looked up and does not exist (fail closed).
  const inboxMeta = new Map<string, { orgId: string; podId: string | null } | null>();

  async function resolveInbox(inboxId: string): Promise<{ orgId: string; podId: string | null } | null> {
    if (inboxMeta.has(inboxId)) return inboxMeta.get(inboxId)!;
    let meta: { orgId: string; podId: string | null } | null = null;
    try {
      const rows = await db
        .select({ org_id: schema.inboxes.org_id, pod_id: schema.inboxes.pod_id })
        .from(schema.inboxes)
        .where(eq(schema.inboxes.id, inboxId))
        .limit(1);
      const row = rows[0];
      if (row) meta = { orgId: row.org_id, podId: row.pod_id ?? null };
    } catch {
      meta = null; // fail closed on lookup error
    }
    inboxMeta.set(inboxId, meta);
    return meta;
  }

  async function handleMessage(raw: string) {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === "subscribe") {
        if (Array.isArray(msg.event_types)) {
          eventTypes = new Set(msg.event_types.map(String));
        }
        if (msg.inbox_id) {
          const inboxId = String(msg.inbox_id);
          // Enforce the org boundary for ALL principals (incl. admin/org-wide,
          // where inboxIds and podInboxSet are both null), plus the inbox_ids
          // restriction and pod scope. Resolve the inbox's org/pod first; a
          // missing inbox resolves to null and fails closed.
          const meta = await resolveInbox(inboxId);
          const allowed = canSubscribeInbox(
            { orgId, inboxIds, podInboxSet },
            { inboxId, inboxOrgId: meta?.orgId ?? null, inboxPodId: meta?.podId ?? null },
          );
          if (!allowed) {
            // Preserve the distinct pod message when a pod-scoped principal is
            // otherwise in-org; everything else is a generic authorization fail.
            const podMismatch =
              podInboxSet !== null &&
              !podInboxSet.has(inboxId) &&
              meta?.orgId === orgId &&
              (inboxIds === null || inboxIds.includes(inboxId));
            ws.send(
              JSON.stringify({
                type: "error",
                message: podMismatch ? "inbox belongs to a different pod" : "not authorized for inbox",
              }),
            );
            return;
          }
          await sub.subscribe(`inbox:${inboxId}`);
        }
        ws.send(JSON.stringify({ type: "subscribed", inbox_id: msg.inbox_id ?? null, event_types: msg.event_types ?? null }));
      }
    } catch {
      ws.send(JSON.stringify({ type: "error", message: "invalid message" }));
    }
  }

  // Resolve the principal's inbox scope first, subscribe the org channel, then
  // replay any messages buffered during auth and start handling live ones.
  void (async () => {
    if (cred.kind === "key") {
      const keyHash = hashString(cred.value);
      const rows = await db.select().from(schema.api_keys).where(eq(schema.api_keys.key_hash, keyHash)).limit(1);
      const k = rows[0];
      // Fail closed: expired keys must never subscribe (belt + authorize).
      if (!k || k.revoked_at || (k.expires_at && k.expires_at < new Date())) {
        ws.close(4001, "unauthorized");
        return;
      }
      inboxIds = k.inbox_ids ?? null;
      orgId = k.org_id ?? null;
      // Pod-scoped key: precompute its pod's inbox ids to filter the fan-out.
      if (k.pod_id && orgId) {
        const podRows = await db
          .select({ id: schema.inboxes.id })
          .from(schema.inboxes)
          .where(and(eq(schema.inboxes.org_id, orgId), eq(schema.inboxes.pod_id, k.pod_id)));
        podInboxSet = new Set(podRows.map((r) => r.id));
      }
    } else {
      const rows = await db
        .select()
        .from(schema.sessions)
        .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
        .where(eq(schema.sessions.token, cred.value))
        .limit(1);
      const user = rows[0]?.user;
      orgId = user?.org_id ?? null;
      if (!orgId || !user) {
        // Fail closed: cannot resolve session → close rather than org-wide leak.
        ws.close(4001, "unauthorized");
        return;
      }
      const role = (user.role ?? "member") as GlobalRole;
      try {
        inboxIds = await computeVisibleInboxIds(orgId, user.id, role);
      } catch {
        ws.close(4001, "unauthorized");
        return;
      }
    }
    if (orgId) await sub.subscribe(`org:${orgId}`);
    for (const raw of early) await handleMessage(raw);
    ws.on("message", (data) => void handleMessage(data.toString()));
  })();

  sub.on("message", (_channel, payload) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    // Filter by event type before forwarding.
    let type: string | undefined;
    let evtInboxId: string | undefined;
    try {
      const parsed = JSON.parse(payload.toString());
      type = parsed?.type;
      evtInboxId = parsed?.inbox_id;
    } catch {
      // non-JSON payload — forward as-is
    }
    // Pod isolation: a pod-scoped connection only sees events for its pod's
    // inboxes (the org channel would otherwise leak every pod's events).
    if (podInboxSet !== null && (!evtInboxId || !podInboxSet.has(evtInboxId))) return;
    // Session/member isolation: when inboxIds is a concrete set, filter org
    // fan-out so members never see other inboxes' live events. Fail closed when
    // the event has no inbox_id (cannot prove the member is allowed to see it).
    if (inboxIds !== null) {
      if (!evtInboxId || !inboxIds.includes(evtInboxId)) return;
    }
    if (type) {
      if (eventTypes) {
        if (!eventTypes.has(type)) return;
      } else if (DEFAULT_EXCLUDED.has(type)) {
        return;
      }
    }
    ws.send(payload.toString());
  });

  ws.on("close", () => {
    sub.quit().catch(() => {});
  });
}

// Keep isNull available if schema queries need it later without unused-import noise.
void isNull;
