/**
 * Event taxonomy — shared between WebSocket stream and outbound webhooks.
 * Keeping these in one place guarantees the WS push and the HTTP webhook
 * deliver the same payload shape.
 */

export const MESSAGE_EVENTS = [
  "message.received",
  // Inbound verdict sub-events (spam/blocklist/failed-auth). Excluded from the
  // default WS subscription; opt in explicitly.
  "message.received.spam",
  "message.received.blocked",
  "message.received.unauthenticated",
  "message.sent",
  "message.delivered",
  "message.bounced",
  "message.complained",
  "message.rejected",
] as const;

export const DRAFT_EVENTS = [
  "draft.pending_approval",
  "draft.approved",
  "draft.rejected",
  "draft.expired",
  "draft.sent",
] as const;

export const THREAD_EVENTS = ["thread.created", "thread.updated"] as const;

export const DOMAIN_EVENTS = ["domain.verified"] as const;

export const ALL_EVENTS = [...MESSAGE_EVENTS, ...DRAFT_EVENTS, ...THREAD_EVENTS, ...DOMAIN_EVENTS] as const;

/** Verdict sub-events excluded from the default WebSocket subscription. */
export const DEFAULT_WS_EXCLUDED_EVENTS = [
  "message.received.spam",
  "message.received.blocked",
  "message.received.unauthenticated",
] as const;

export type EventName = (typeof ALL_EVENTS)[number];

export interface BaseEvent<T = unknown> {
  type: EventName;
  /** ISO timestamp */
  at: string;
  /** id of the owning inbox */
  inbox_id: string;
  /** id of the org (multi-tenant-ready) */
  org_id: string;
  data: T;
}

export interface MessageEventData {
  message_id: string;
  thread_id: string;
  from: string;
  to: string[];
  subject: string;
  snippet?: string;
}

export interface DraftEventData {
  draft_id: string;
  agent_id?: string;
  policy_id?: string;
  to: string[];
  subject: string;
}

export interface ThreadEventData {
  thread_id: string;
  subject: string;
  snippet?: string;
}
