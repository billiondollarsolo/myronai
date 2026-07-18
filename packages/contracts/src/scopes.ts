/**
 * RBAC scopes for MyronAI API keys.
 *
 * Every scope is `resource:action`. API keys carry a set of scopes and an
 * optional allow-list of inbox ids they may touch. Middleware enforces both.
 *
 * Role presets are bundles of scopes intended for common agent profiles:
 *   - reader:  read-only access to permitted inboxes
 *   - sender:  reader + send/reply/forward
 *   - agent:   sender + drafts + labels (NOT drafts:approve; humans approve)
 *   - admin:   everything, incl. key/webhook/policy/settings management
 *
 * A key that lacks `messages:send` (e.g. the default `agent` preset) is forced
 * through the approval-policy engine: send attempts become `pending_approval`
 * drafts rather than going out directly.
 */

export const SCOPES = [
  // Inboxes
  "inbox:read",
  "inbox:write",
  "inbox:delete",

  // Messages
  "messages:read",
  "messages:write", // flag mutations (star/archive/trash/unread) — not send
  "messages:send",
  "messages:reply",
  "messages:forward",
  "messages:delete",
  "messages:search",

  // Drafts / approvals
  "drafts:create",
  "drafts:read",
  "drafts:approve", // human-only in practice

  // Labels (agent workflow state machine)
  "labels:read",
  "labels:write",

  // Attachments
  "attachments:read",

  // Management (typically admin-only)
  "keys:manage",
  "webhooks:manage",
  "agents:manage",
  "policies:manage",
  "domains:manage",
  "lists:manage",
  "settings:manage",

  // Metrics (self-monitoring)
  "metrics:read",

  // Streaming
  "stream:read",
] as const;

export type Scope = (typeof SCOPES)[number];

// ── Human role model (orthogonal to API-key scopes) ────────────────────────
/** Global org-wide human role. */
export const GLOBAL_ROLES = ["owner", "admin", "member"] as const;
export type GlobalRole = (typeof GLOBAL_ROLES)[number];

/** Per-agent assignment role (scopes a member's inbox visibility + approvals). */
export const AGENT_ROLES = ["agent_admin", "approver", "viewer"] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** A user's per-agent assignment, as returned by whoami / users API. */
export interface AgentAssignment {
  agent_id: string;
  role: AgentRole;
}

export const ROLE_PRESETS = {
  reader: ["inbox:read", "messages:read", "labels:read", "attachments:read", "messages:search", "drafts:read", "stream:read", "metrics:read"] as Scope[],
  sender: [
    "inbox:read",
    "messages:read",
    "messages:write",
    "messages:send",
    "messages:reply",
    "messages:forward",
    "messages:search",
    "labels:read",
    "labels:write",
    "attachments:read",
    "drafts:read",
    "stream:read",
    "metrics:read",
  ] as Scope[],
  agent: [
    "inbox:read",
    "messages:read",
    "messages:write",
    // NOTE: messages:send intentionally omitted -> routed through approvals
    "messages:reply",
    "messages:forward",
    "messages:search",
    "drafts:create",
    "drafts:read",
    "labels:read",
    "labels:write",
    "attachments:read",
    "stream:read",
    "metrics:read",
  ] as Scope[],
  admin: [...SCOPES] as Scope[],
} as const;

export type RolePreset = keyof typeof ROLE_PRESETS;

export const ALL_SCOPES: Scope[] = [...SCOPES];

/** Expand a role preset name to its concrete scopes. Returns the input if not a preset. */
export function resolveScopes(input: (Scope | RolePreset)[]): Scope[] {
  const out = new Set<Scope>();
  for (const item of input) {
    if (item in ROLE_PRESETS) {
      for (const s of ROLE_PRESETS[item as RolePreset]) out.add(s);
    } else {
      out.add(item as Scope);
    }
  }
  return [...out];
}

/** True if `held` scopes satisfy `required`. */
export function hasScope(held: Scope[], required: Scope): boolean {
  return held.includes(required) || held.includes("admin" as Scope) || held.includes("*" as Scope);
}

/** Scopes a human user holds (session auth bypasses the scope list). */
export const HUMAN_SCOPES: Scope[] = [...SCOPES];
