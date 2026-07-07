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

export async function evaluatePolicy(ctx: ActionContext): Promise<PolicyDecision> {
  const policies = await loadPolicies(ctx.org_id, ctx.agent_id);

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
    // No rule matched in this policy; fall through to its default
    return {
      effect: policy.default_effect,
      matched_policy_id: policy.id,
    };
  }

  // No policies at all → default to require_approval for safety
  return { effect: "require_approval", reason: "No active policy; defaulting to require approval" };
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
      const re = new RegExp(String(value ?? ""));
      return op === "neq" ? !re.test(ctx.subject) : re.test(ctx.subject);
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
