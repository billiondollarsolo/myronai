import { and, desc, eq, isNull } from "drizzle-orm";
import type { ApprovalPolicy, PolicyRule } from "@myronai/contracts";
import { db, schema } from "@myronai/db";

/**
 * The approval-policy engine.
 *
 * Given an agent (optional) and an action context (recipients, subject,
 * attachments, size, etc.), evaluate all matching active policies in
 * priority order. The first rule whose conditions all match determines the
 * effect; if no rule matches, the policy's default_effect applies.
 *
 * Returns `require_approval` to halt and create an approval_request,
 * `allow` to proceed directly, or `deny` to reject outright.
 */

export interface ActionContext {
  agent_id?: string | null;
  inbox_id: string;
  org_id: string;
  action_type: "send" | "reply" | "reply_all" | "forward" | "delete";
  recipients: string[];
  subject: string;
  has_attachment: boolean;
  message_size: number;
  /** domains considered internal (owned) for recipient_is_external checks. */
  internal_domains: string[];
}

export type PolicyEffect = "require_approval" | "allow" | "deny";

export interface PolicyDecision {
  effect: PolicyEffect;
  matched_policy_id?: string;
  matched_rule?: PolicyRule;
  reason?: string;
}

/**
 * Pure multi-policy evaluation (agent policies first, then org). Returns on the
 * first matching rule; only after no rule matches applies the highest-priority
 * policy's default_effect. Exported for unit tests.
 */
export function decideFromPolicies(policies: ApprovalPolicy[], ctx: ActionContext): PolicyDecision {
  for (const policy of policies) {
    for (const rule of policy.rules) {
      if (matchesAll(rule, ctx)) {
        return {
          effect: rule.effect,
          matched_policy_id: policy.id,
          matched_rule: rule,
          reason: rule.reason,
        };
      }
    }
  }
  if (policies.length > 0) {
    return {
      effect: policies[0]!.default_effect,
      matched_policy_id: policies[0]!.id,
    };
  }
  return { effect: "require_approval", reason: "No active policy; defaulting to require approval" };
}

export async function evaluatePolicy(ctx: ActionContext): Promise<PolicyDecision> {
  const policies = await loadPolicies(ctx.org_id, ctx.agent_id);
  return decideFromPolicies(policies, ctx);
}

/**
 * Build the policy {@link ActionContext} from a saved/scheduled draft. Pure —
 * the caller supplies the org's internal domains. Recipients include BCC (a
 * dropped-BCC list was a prior approval bypass), so the draft-send and
 * scheduled-send paths gate on the same policy as a direct send.
 */
export function draftActionContext(
  draft: {
    agent_id?: string | null;
    inbox_id: string;
    org_id: string;
    to_addresses: string[];
    cc_addresses?: string[] | null;
    bcc_addresses?: string[] | null;
    subject: string;
    text_body?: string | null;
    html_body?: string | null;
  },
  internalDomains: string[],
  actionType: ActionContext["action_type"] = "send",
): ActionContext {
  const text = draft.text_body ?? "";
  const html = draft.html_body ?? "";
  return {
    agent_id: draft.agent_id ?? null,
    inbox_id: draft.inbox_id,
    org_id: draft.org_id,
    action_type: actionType,
    recipients: [...draft.to_addresses, ...(draft.cc_addresses ?? []), ...(draft.bcc_addresses ?? [])],
    subject: draft.subject,
    has_attachment: false,
    message_size: Buffer.byteLength(text + html, "utf8"),
    internal_domains: internalDomains,
  };
}

async function loadPolicies(org_id: string, agent_id?: string | null): Promise<ApprovalPolicy[]> {
  const conds = [
    eq(schema.approval_policies.org_id, org_id),
    eq(schema.approval_policies.is_active, true),
    isNull(schema.approval_policies.agent_id), // org-scoped policies
  ];
  const orgPolicies = await db
    .select()
    .from(schema.approval_policies)
    .where(and(...conds))
    .orderBy(desc(schema.approval_policies.updated_at));

  let agentPolicies: typeof orgPolicies = [];
  if (agent_id) {
    agentPolicies = await db
      .select()
      .from(schema.approval_policies)
      .where(
        and(
          eq(schema.approval_policies.org_id, org_id),
          eq(schema.approval_policies.agent_id, agent_id),
          eq(schema.approval_policies.is_active, true),
        ),
      )
      .orderBy(desc(schema.approval_policies.updated_at));
  }

  // Agent-scoped policies take priority over org-scoped
  return [...agentPolicies, ...orgPolicies] as unknown as ApprovalPolicy[];
}

function matchesAll(rule: PolicyRule, ctx: ActionContext): boolean {
  if (!rule.conditions || rule.conditions.length === 0) return true; // unconditional rule
  return rule.conditions.every((cond) => matchesOne(cond, ctx));
}

function matchesOne(
  cond: { field: string; op?: string; value?: unknown },
  ctx: ActionContext,
): boolean {
  const { field, op = "eq", value } = cond;
  switch (field) {
    case "recipient_domain": {
      const domains = ctx.recipients.map((r) => r.split("@")[1]?.toLowerCase() ?? "");
      const v = String(value ?? "").toLowerCase();
      if (op === "eq") return domains.includes(v);
      if (op === "neq") return !domains.includes(v);
      if (op === "in" && Array.isArray(value)) {
        const list = value.map(String);
        return domains.some((d) => list.includes(d));
      }
      return false;
    }
    case "recipient_in_list": {
      const list = Array.isArray(value) ? value.map(String) : [String(value ?? "")];
      const matched = ctx.recipients.some((r) => list.includes(r.toLowerCase()));
      return op === "not_in" ? !matched : matched;
    }
    case "recipient_is_external": {
      const external = ctx.recipients.some((r) => {
        const d = r.split("@")[1]?.toLowerCase() ?? "";
        return !ctx.internal_domains.includes(d);
      });
      return op === "false" ? !external : external;
    }
    case "has_attachment": {
      return op === "false" ? !ctx.has_attachment : ctx.has_attachment;
    }
    case "reply_all": {
      return ctx.action_type === "reply_all";
    }
    case "subject_matches": {
      try {
        const re = new RegExp(String(value ?? ""));
        // Cap subject length to bound worst-case ReDoS cost on a single request.
        const subject = ctx.subject.length > 4096 ? ctx.subject.slice(0, 4096) : ctx.subject;
        return op === "neq" ? !re.test(subject) : re.test(subject);
      } catch (e) {
        console.warn("[policy] subject_matches invalid pattern:", e instanceof Error ? e.message : e);
        return false;
      }
    }
    case "message_size_gt": {
      const n = Number(value ?? 0);
      return ctx.message_size > n;
    }
    case "recipient_count_gt": {
      const n = Number(value ?? 0);
      return ctx.recipients.length > n;
    }
    default:
      return false;
  }
}
