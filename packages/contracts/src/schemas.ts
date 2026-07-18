import { z } from "zod";
import { ALL_EVENTS } from "./events.js";
import { SCOPES, ROLE_PRESETS } from "./scopes.js";

// ── primitives ──────────────────────────────────────────
export const idSchema = z.string().min(1);
export const emailSchema = z.string().email();
export const emailListSchema = z.array(emailSchema).min(1).max(100);

/** Reject literal private/loopback/metadata IP hosts at write time (SSRF). */
export const publicUrlSchema = z
  .string()
  .url()
  .refine((raw) => {
    try {
      // Parse without relying on DOM lib `URL` (contracts tsconfig is bare).
      const m = raw.match(/^(https?):\/\/([^/?#]+)/i);
      if (!m) return false;
      let host = (m[2] ?? "").toLowerCase();
      // strip userinfo and port / brackets for IPv6
      if (host.includes("@")) host = host.split("@").pop()!;
      if (host.startsWith("[")) {
        const end = host.indexOf("]");
        host = end >= 0 ? host.slice(1, end) : host;
      } else if (host.includes(":")) {
        host = host.split(":")[0]!;
      }
      if (host === "localhost" || host.endsWith(".localhost") || host === "metadata.google.internal") return false;
      // Unwrap IPv4-mapped IPv6 (dotted, hex, or expanded) → a.b.c.d for private checks.
      // e.g. ::ffff:127.0.0.1, ::ffff:7f00:1, 0:0:0:0:0:ffff:10.0.0.1
      let v4host: string | null = null;
      {
        const dotted =
          host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/) ??
          host.match(/^(?:0:)*ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
        if (dotted) v4host = dotted[1]!;
        else {
          const hex =
            host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/) ??
            host.match(/^(?:0:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
          if (hex) {
            const hi = parseInt(hex[1]!, 16);
            const lo = parseInt(hex[2]!, 16);
            if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
              v4host = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
            }
          }
        }
      }
      const ipHost = v4host ?? host;
      // IPv4 private / loopback / link-local / CGNAT
      const ip = ipHost.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
      if (ip) {
        const a = Number(ip[1]);
        const b = Number(ip[2]);
        if (a === 10 || a === 127 || a === 0) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 168) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
        // Public IPv4 (or public mapped) is fine.
        if (v4host) return true;
      }
      // IPv6 loopback / ULA / link-local — only apply prefix checks to IPv6
      // literals (net-style), not hostnames like fcm.example.com / fd-cdn.example.com.
      const isIpv6 =
        host.includes(":") ||
        /^[0-9a-f]{1,4}(:[0-9a-f]{0,4}){1,7}$/i.test(host) ||
        host === "::1";
      if (isIpv6) {
        if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }, { message: "Webhook URL must not target private, loopback, or metadata addresses" });
export const isoDateSchema = z.string().datetime({ offset: true });
export const localPartSchema = z
  .string()
  .regex(/^[a-z0-9._+-]+$/i, "invalid local part")
  .min(1)
  .max(64);
export const domainSchema = z.string().regex(/^([a-z0-9-]+\.)+[a-z]{2,}$/i, "invalid domain");

// ── orgs / agents ───────────────────────────────────────
export const AgentSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  name: z.string(),
  description: z.string().nullable(),
  default_inbox_id: idSchema.nullable(),
  status: z.enum(["active", "paused", "disabled"]),
  created_at: isoDateSchema,
});
export type Agent = z.infer<typeof AgentSchema>;

// ── domains ─────────────────────────────────────────────
export const DomainSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  name: domainSchema,
  dkim_selector: z.string().default("myronai"),
  // Private signing keys must never appear in API responses (see admin redactDomain).
  spf_ok: z.boolean().default(false),
  dkim_ok: z.boolean().default(false),
  dmarc_ok: z.boolean().default(false),
  outbound_provider: z.enum(["resend", "ses", "postmark", "log"]).default("log"),
  is_default: z.boolean().default(false),
  created_at: isoDateSchema,
});
export type Domain = z.infer<typeof DomainSchema>;

// ── inboxes ─────────────────────────────────────────────
export const InboxSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  domain_id: idSchema,
  email_address: z.string().email(),
  local_part: localPartSchema,
  agent_id: idSchema.nullable(),
  display_name: z.string().nullable(),
  forwarding_to: z.array(emailSchema).default([]),
  allow_list: z.array(z.string()).default([]),
  block_list: z.array(z.string()).default([]),
  retention_days: z.number().int().nullable(),
  created_at: isoDateSchema,
  unread_count: z.number().int().optional(),
  metadata: z.record(z.unknown()).default({}),
});
export type Inbox = z.infer<typeof InboxSchema>;

export const CreateInboxSchema = z.object({
  domain_id: idSchema.optional(),
  pod_id: idSchema.optional(),
  local_part: localPartSchema.optional(),
  agent_id: idSchema.optional(),
  display_name: z.string().optional(),
  forwarding_to: z.array(emailSchema).optional(),
  allow_list: z.array(z.string()).optional(),
  block_list: z.array(z.string()).optional(),
  retention_days: z.number().int().positive().optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type CreateInbox = z.infer<typeof CreateInboxSchema>;

export const PatchInboxSchema = z.object({
  display_name: z.string().nullable().optional(),
  forwarding_to: z.array(emailSchema).optional(),
  allow_list: z.array(z.string()).optional(),
  block_list: z.array(z.string()).optional(),
  retention_days: z.number().int().positive().nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
});
export type PatchInbox = z.infer<typeof PatchInboxSchema>;

// ── threads / messages ──────────────────────────────────
export const ThreadSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  inbox_id: idSchema,
  subject: z.string(),
  snippet: z.string().nullable(),
  last_message_at: isoDateSchema,
  labels: z.array(z.string()).default([]),
  participants: z.array(z.string()).default([]),
  unread: z.boolean().default(false),
  message_count: z.number().int().default(0),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const AttachmentSchema = z.object({
  id: idSchema,
  message_id: idSchema,
  filename: z.string(),
  content_type: z.string(),
  size: z.number().int(),
  storage_key: z.string(),
  cid: z.string().nullable(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const MessageSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  thread_id: idSchema,
  inbox_id: idSchema,
  from: z.string(),
  to: z.array(z.string()),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).default([]),
  subject: z.string(),
  text_body: z.string().nullable(),
  html_body: z.string().nullable(),
  extracted_text: z.string().nullable(),
  extracted_html: z.string().nullable(),
  raw_eml_ref: z.string().nullable(),
  direction: z.enum(["inbound", "outbound"]),
  status: z.enum(["received", "queued", "sent", "delivered", "bounced", "complained", "failed"]),
  verdict: z.enum(["spam", "blocked", "unauthenticated"]).nullable().optional(),
  scanner_results: z
    .array(
      z.object({
        scanner: z.string(),
        verdict: z.enum(["spam", "virus"]).nullable(),
        score: z.number().optional(),
        action: z.enum(["reject", "flag"]).optional(),
        labels: z.array(z.string()).optional(),
      }),
    )
    .nullable()
    .optional(),
  message_id_header: z.string().nullable(),
  in_reply_to: z.string().nullable(),
  references: z.array(z.string()).default([]),
  created_at: isoDateSchema,
  attachments: z.array(AttachmentSchema).optional(),
});
export type Message = z.infer<typeof MessageSchema>;

// An attachment is provided either inline (base64 `data`) or by `url` (server
// fetches it, SSRF-guarded). `content_id` + `content_disposition` support inline
// (CID) images.
export const SendAttachmentSchema = z
  .object({
    filename: z.string(),
    content_type: z.string().optional(),
    data: z.string().base64().optional(),
    url: z.string().url().optional(),
    content_id: z.string().optional(),
    content_disposition: z.enum(["attachment", "inline"]).optional(),
  })
  .refine((a) => !!a.data !== !!a.url, { message: "Provide exactly one of data or url" });
export type SendAttachment = z.infer<typeof SendAttachmentSchema>;

const MAX_BODY_CHARS = 2_000_000; // ~2MB text/html each
export const SendMessageSchema = z.object({
  to: emailListSchema,
  cc: z.array(emailSchema).max(100).optional(),
  bcc: z.array(emailSchema).max(100).optional(),
  subject: z.string().min(1).max(998),
  text: z.string().max(MAX_BODY_CHARS).optional(),
  html: z.string().max(MAX_BODY_CHARS).optional(),
  from: z.string().email().optional(), // send-as: must be an alias of the sending inbox
  reply_to_message_id: idSchema.optional(),
  attachments: z.array(SendAttachmentSchema).max(20).optional(),
});
export type SendMessage = z.infer<typeof SendMessageSchema>;

// ── forward ─────────────────────────────────────────────────────────────
export const ForwardMessageSchema = z.object({
  to: emailListSchema,
  cc: z.array(emailSchema).max(100).optional(),
  bcc: z.array(emailSchema).max(100).optional(),
  text: z.string().max(MAX_BODY_CHARS).optional(),
  html: z.string().max(MAX_BODY_CHARS).optional(),
  attachments: z.array(SendAttachmentSchema).max(20).optional(),
});
export type ForwardMessage = z.infer<typeof ForwardMessageSchema>;
export const SearchMessagesSchema = z.object({
  q: z.string().min(1),
  inbox_id: idSchema.optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
});

// ── drafts / approvals ──────────────────────────────────
export const DraftSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  inbox_id: idSchema,
  agent_id: idSchema.nullable(),
  to: z.array(z.string()),
  cc: z.array(z.string()).default([]),
  bcc: z.array(z.string()).default([]),
  subject: z.string(),
  text: z.string().nullable(),
  html: z.string().nullable(),
  state: z.enum(["draft", "pending_approval", "approved", "rejected", "sent", "expired"]),
  created_by_policy_id: idSchema.nullable(),
  created_at: isoDateSchema,
  decided_at: isoDateSchema.nullable(),
  decided_by: idSchema.nullable(),
  expires_at: isoDateSchema.nullable(),
});
export type Draft = z.infer<typeof DraftSchema>;

export const CreateDraftSchema = SendMessageSchema.extend({
  inbox_id: idSchema.optional(),
  /** Schedule the draft to send at this time (ISO). Must be in the future. */
  send_at: isoDateSchema.optional(),
});
export type CreateDraft = z.infer<typeof CreateDraftSchema>;

export const PatchDraftSchema = z.object({
  to: z.array(emailSchema).optional(),
  cc: z.array(emailSchema).nullable().optional(),
  bcc: z.array(emailSchema).nullable().optional(),
  subject: z.string().optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  /** Reschedule (ISO, future) or cancel scheduling (null). */
  send_at: isoDateSchema.nullable().optional(),
});
export type PatchDraft = z.infer<typeof PatchDraftSchema>;

// ── approval policies ───────────────────────────────────
export const PolicyConditionSchema = z.object({
  field: z.enum([
    "recipient_domain",
    "has_attachment",
    "recipient_in_list",
    "subject_matches",
    "message_size_gt",
    "reply_all",
    "recipient_count_gt",
    "recipient_is_external",
  ]),
  op: z.enum(["eq", "neq", "in", "not_in", "matches", "gt", "lt", "true", "false"]).default("eq"),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
});

export const PolicyRuleSchema = z.object({
  // all conditions must match (AND)
  conditions: z.array(PolicyConditionSchema).default([]),
  effect: z.enum(["require_approval", "allow", "deny"]),
  reason: z.string().optional(),
});

export const ApprovalPolicySchema = z.object({
  id: idSchema,
  org_id: idSchema,
  agent_id: idSchema.nullable(),
  name: z.string(),
  scope: z.enum(["agent", "inbox", "org"]).default("agent"),
  rules: z.array(PolicyRuleSchema),
  // when no rule matches:
  default_effect: z.enum(["require_approval", "allow", "deny"]).default("require_approval"),
  auto_reject_after_minutes: z.number().int().positive().nullable(),
  is_active: z.boolean().default(true),
  created_at: isoDateSchema,
});
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;
export type PolicyRule = z.infer<typeof PolicyRuleSchema>;
export type PolicyCondition = z.infer<typeof PolicyConditionSchema>;

export const ApprovalRequestSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  policy_id: idSchema.nullable(),
  agent_id: idSchema.nullable(),
  draft_id: idSchema.nullable(),
  action_type: z.enum(["send", "reply", "reply_all", "forward", "delete"]),
  payload: z.record(z.unknown()),
  status: z.enum(["pending", "approved", "rejected", "expired", "executed"]),
  reason: z.string().nullable(),
  decided_by: idSchema.nullable(),
  decided_at: isoDateSchema.nullable(),
  created_at: isoDateSchema,
  expires_at: isoDateSchema.nullable(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

// ── labels ──────────────────────────────────────────────
export const LabelSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  inbox_id: idSchema,
  name: z.string(),
  color: z.string().default("#6b7280"),
});
export type Label = z.infer<typeof LabelSchema>;

// ── api keys ────────────────────────────────────────────
export const ApiKeySchema = z.object({
  id: idSchema,
  org_id: idSchema,
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(z.enum(SCOPES)),
  role: z.enum(Object.keys(ROLE_PRESETS) as [string, ...string[]]).optional(),
  inbox_ids: z.array(idSchema).nullable(), // null = all inboxes
  agent_id: idSchema.nullable(),
  expires_at: isoDateSchema.nullable(),
  last_used_at: isoDateSchema.nullable(),
  created_at: isoDateSchema,
});
export type ApiKey = z.infer<typeof ApiKeySchema>;

export const CreateApiKeySchema = z.object({
  name: z.string().min(1),
  scopes: z.array(z.enum(SCOPES)).optional(),
  role: z.enum(Object.keys(ROLE_PRESETS) as [string, ...string[]]).optional(),
  inbox_ids: z.array(idSchema).nullable().optional(),
  agent_id: idSchema.nullable().optional(),
  expires_at: isoDateSchema.nullable().optional(),
  rate_limit_per_minute: z.number().int().min(0).nullable().optional(),
  ip_allow_list: z.array(z.string()).nullable().optional(),
  // Scope this key to a pod (tenant): it can only see/create resources in that pod.
  pod_id: idSchema.nullable().optional(),
});
export type CreateApiKey = z.infer<typeof CreateApiKeySchema>;

// ── pods (multi-tenancy) ────────────────────────────────────
export const PodSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  name: z.string(),
  key_prefix: z.string().nullable(),
  created_at: isoDateSchema,
});
export type Pod = z.infer<typeof PodSchema>;

export const CreatePodSchema = z.object({
  name: z.string().min(1),
  key_prefix: z.string().optional(),
});
export type CreatePod = z.infer<typeof CreatePodSchema>;

export const PatchApiKeySchema = z.object({
  name: z.string().min(1).optional(),
  inbox_ids: z.array(idSchema).nullable().optional(),
  agent_id: idSchema.nullable().optional(),
  expires_at: isoDateSchema.nullable().optional(),
  rate_limit_per_minute: z.number().int().min(0).nullable().optional(),
  ip_allow_list: z.array(z.string()).nullable().optional(),
});
export type PatchApiKey = z.infer<typeof PatchApiKeySchema>;

export const ApiKeyWithSecretSchema = ApiKeySchema.extend({
  key: z.string(),
});
export type ApiKeyWithSecret = z.infer<typeof ApiKeyWithSecretSchema>;

// ── webhooks ────────────────────────────────────────────
export const WebhookSchema = z.object({
  id: idSchema,
  org_id: idSchema,
  url: z.string().url(),
  events: z.array(z.enum(ALL_EVENTS)),
  secret: z.string(),
  status: z.enum(["active", "disabled"]).default("active"),
  created_at: isoDateSchema,
});
export type Webhook = z.infer<typeof WebhookSchema>;

export const CreateWebhookSchema = z.object({
  url: publicUrlSchema,
  events: z.array(z.enum(ALL_EVENTS)).min(1),
  // Optional inbox filter (≤20). Empty/omitted = all inboxes in the org.
  inbox_ids: z.array(idSchema).max(20).nullable().optional(),
});
export type CreateWebhook = z.infer<typeof CreateWebhookSchema>;

export const PatchWebhookSchema = z.object({
  url: publicUrlSchema.optional(),
  events: z.array(z.enum(ALL_EVENTS)).min(1).optional(),
  inbox_ids: z.array(idSchema).max(20).nullable().optional(),
  status: z.enum(["active", "disabled"]).optional(),
});
export type PatchWebhook = z.infer<typeof PatchWebhookSchema>;

// ── pagination ──────────────────────────────────────────
export const PaginatedSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    items: z.array(item),
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
  });

// ── errors ──────────────────────────────────────────────
export const ErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ErrorSchema>;

export const ErrorCode = {
  UNAUTHORIZED: "unauthorized",
  FORBIDDEN: "forbidden",
  NOT_FOUND: "not_found",
  VALIDATION: "validation",
  CONFLICT: "conflict",
  RATE_LIMITED: "rate_limited",
  APPROVAL_REQUIRED: "approval_required",
  INTERNAL: "internal",
} as const;
