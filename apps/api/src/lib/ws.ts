import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "node:http";
import { createHash } from "node:crypto";
import { createRedis } from "@myronai/queue";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { hashString } from "@myronai/config";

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

async function authorize(ws: WebSocket, apiKey: string | null, session: string | null): Promise<boolean> {
  if (apiKey) {
    const keyHash = hashString(apiKey);
    const rows = await db.select().from(schema.api_keys).where(eq(schema.api_keys.key_hash, keyHash)).limit(1);
    return !!rows[0] && !rows[0].revoked_at;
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

  async function handleMessage(raw: string) {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === "subscribe") {
        if (Array.isArray(msg.event_types)) {
          eventTypes = new Set(msg.event_types.map(String));
        }
        if (msg.inbox_id) {
          // Verify access before subscribing (inbox_ids restriction + pod scope).
          if (inboxIds !== null && !inboxIds.includes(msg.inbox_id)) {
            ws.send(JSON.stringify({ type: "error", message: "not authorized for inbox" }));
            return;
          }
          if (podInboxSet !== null && !podInboxSet.has(msg.inbox_id)) {
            ws.send(JSON.stringify({ type: "error", message: "inbox belongs to a different pod" }));
            return;
          }
          await sub.subscribe(`inbox:${msg.inbox_id}`);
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
      inboxIds = k?.inbox_ids ?? null;
      orgId = k?.org_id ?? null;
      // Pod-scoped key: precompute its pod's inbox ids to filter the fan-out.
      if (k?.pod_id && orgId) {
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
      orgId = rows[0]?.user.org_id ?? null;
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
