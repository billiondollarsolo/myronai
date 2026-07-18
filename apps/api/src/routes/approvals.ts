import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import { randomId } from "@myronai/config";
import {
  canApproveFor,
  checkInboxAccess,
  requireAuth,
  requireHuman,
  requireScope,
  type AuthPrincipal,
} from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { enqueue, QUEUES, type WebhookJob } from "@myronai/queue";
import { auditFromPrincipal, publishEvent, makeEvent } from "@myronai/core";
import { loadInbox } from "./inboxes.js";
import { createOutboundMessage, serializeDraft, serializeMessage } from "./messages.js";
import { evaluatePolicy, draftActionContext, type PolicyDecision } from "../lib/policy.js";

type Vars = { principal: AuthPrincipal };
export const approvals = new Hono<{ Variables: Vars }>();

type DraftRow = typeof schema.drafts.$inferSelect;

/**
 * Evaluate the approval policy for dispatching a draft (immediate or scheduled).
 * Closes the send-without-approval bypass: the saved-draft send and
 * scheduled-send paths must gate on the same policy as a direct send.
 */
async function draftPolicyDecision(draft: {
  agent_id: string | null;
  inbox_id: string;
  org_id: string;
  to_addresses: string[];
  cc_addresses?: string[] | null;
  bcc_addresses?: string[] | null;
  subject: string;
  text_body?: string | null;
  html_body?: string | null;
}): Promise<PolicyDecision> {
  const domains = (
    await db.select({ name: schema.domains.name }).from(schema.domains).where(eq(schema.domains.org_id, draft.org_id))
  ).map((d) => d.name.toLowerCase());
  return evaluatePolicy(draftActionContext(draft, domains));
}

/** Create the pending approval_request row for a held draft. Returns its id. */
async function insertApprovalRequest(draft: DraftRow, decision: PolicyDecision): Promise<string> {
  const reqId = `apr_${randomId().slice(0, 20)}`;
  await db.insert(schema.approval_requests).values({
    id: reqId,
    org_id: draft.org_id,
    policy_id: decision.matched_policy_id ?? null,
    agent_id: draft.agent_id ?? null,
    draft_id: draft.id,
    action_type: "send",
    payload: {
      to: draft.to_addresses,
      cc: draft.cc_addresses,
      bcc: draft.bcc_addresses,
      subject: draft.subject,
      text: draft.text_body,
      html: draft.html_body,
    } as unknown as Record<string, unknown>,
    status: "pending",
  });
  return reqId;
}

/** Transition an existing draft into pending_approval and create its approval request. */
async function holdDraftForApproval(draft: DraftRow, decision: PolicyDecision): Promise<string> {
  await db
    .update(schema.drafts)
    .set({ state: "pending_approval", send_at: null, send_status: null, created_by_policy_id: decision.matched_policy_id ?? null })
    .where(eq(schema.drafts.id, draft.id));
  return insertApprovalRequest(draft, decision);
}

const UpdateDraftSchema = z.object({
  to: z.array(z.string().email()).optional(),
  cc: z.array(z.string().email()).optional().nullable(),
  bcc: z.array(z.string().email()).optional().nullable(),
  subject: z.string().optional(),
  text: z.string().optional(),
  html: z.string().optional(),
  // Reschedule (future ISO) or cancel scheduling (null).
  send_at: z.string().datetime({ offset: true }).nullable().optional(),
});

// GET /v1/approvals — list pending approval requests (human queue).
// Admins/owners see all org approvals; members see only approvals for agents
// they're assigned to (via user_agent_roles).
approvals.get("/v1/approvals", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const status = c.req.query("status") ?? "pending";

  const isAdmin = p.user_role === "owner" || p.user_role === "admin";
  const assignedAgentIds = p.agent_roles?.map((a) => a.agent_id) ?? [];

  let rows: typeof schema.approval_requests.$inferSelect[];
  if (isAdmin) {
    // Admins see all
    rows = await db
      .select()
      .from(schema.approval_requests)
      .where(
        and(
          eq(schema.approval_requests.org_id, p.org_id),
          eq(schema.approval_requests.status, status as "pending" | "approved" | "rejected" | "expired" | "executed"),
        ),
      )
      .orderBy(desc(schema.approval_requests.created_at));
  } else if (assignedAgentIds.length > 0) {
    // Members see only their assigned agents' approvals
    rows = await db
      .select()
      .from(schema.approval_requests)
      .where(
        and(
          eq(schema.approval_requests.org_id, p.org_id),
          eq(schema.approval_requests.status, status as "pending" | "approved" | "rejected" | "expired" | "executed"),
          inArray(schema.approval_requests.agent_id, assignedAgentIds),
        ),
      )
      .orderBy(desc(schema.approval_requests.created_at));
  } else {
    // No assignments → empty
    rows = [];
  }
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/drafts/:id — get a single draft
approvals.get("/v1/drafts/:id", requireAuth(), requireScope("drafts:read"), async (c) => {
  const p = c.get("principal")!;
  const rows = await db.select().from(schema.drafts).where(eq(schema.drafts.id, c.req.param("id"))).limit(1);
  const draft = rows[0];
  if (!draft) throw Errors.notFound("Draft not found");
  // Enforces org + pod + inbox_ids (a pod-scoped key can't read another pod's draft).
  await checkInboxAccess(p, draft.org_id, draft.inbox_id);
  return c.json(serializeDraft(draft));
});

// GET /v1/inboxes/:id/drafts — list pending drafts for a mailbox
approvals.get("/v1/inboxes/:id/drafts", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const inboxId = c.req.param("id");
  // Enforces org + pod + inbox_ids isolation (same as sibling draft routes).
  await loadInbox(inboxId, p);
  const state = c.req.query("state") ?? "pending_approval";
  const rows = await db
    .select()
    .from(schema.drafts)
    .where(
      and(
        eq(schema.drafts.inbox_id, inboxId),
        eq(schema.drafts.org_id, p.org_id),
        eq(schema.drafts.state, state as "draft" | "pending_approval"),
      ),
    )
    .orderBy(desc(schema.drafts.created_at));
  return c.json({ items: rows.map(serializeDraft), total: rows.length });
});

// POST /v1/inboxes/:id/drafts — agent creates a saved draft (G6)
approvals.post(
  "/v1/inboxes/:id/drafts",
  requireAuth(),
  requireScope("drafts:create"),
  zValidator("json", z.object({
    to: z.array(z.string().email()).default([]),
    cc: z.array(z.string().email()).optional(),
    bcc: z.array(z.string().email()).optional(),
    subject: z.string().min(1),
    text: z.string().optional(),
    html: z.string().optional(),
    send_at: z.string().datetime({ offset: true }).optional(),
  })),
  async (c) => {
    const p = c.get("principal")!;
    const inbox = await loadInbox(c.req.param("id"), p);
    const body = c.req.valid("json");

    let sendAt: Date | null = null;
    if (body.send_at) {
      sendAt = new Date(body.send_at);
      if (sendAt.getTime() <= Date.now()) throw Errors.validation("send_at must be in the future");
    }

    // A scheduled send is dispatched later by the worker sweep with no policy
    // re-check, so gate it here: deny → 403, require_approval → hold (don't schedule).
    let heldDecision: PolicyDecision | null = null;
    if (sendAt) {
      const decision = await draftPolicyDecision({
        agent_id: p.agent_id ?? null,
        inbox_id: inbox.id,
        org_id: p.org_id,
        to_addresses: body.to,
        cc_addresses: body.cc ?? [],
        bcc_addresses: body.bcc ?? [],
        subject: body.subject,
        text_body: body.text ?? null,
        html_body: body.html ?? null,
      });
      if (decision.effect === "deny") throw Errors.forbidden(decision.reason ?? "Send denied by approval policy");
      if (decision.effect === "require_approval") heldDecision = decision;
    }

    const id = `draft_${randomId().slice(0, 20)}`;
    const [created] = await db
      .insert(schema.drafts)
      .values({
        id,
        org_id: p.org_id,
        inbox_id: inbox.id,
        agent_id: p.agent_id ?? null,
        to_addresses: body.to,
        cc_addresses: body.cc ?? [],
        bcc_addresses: body.bcc ?? [],
        subject: body.subject,
        text_body: body.text ?? null,
        html_body: body.html ?? null,
        state: heldDecision ? "pending_approval" : "draft",
        send_at: heldDecision ? null : sendAt,
        send_status: heldDecision ? null : sendAt ? "scheduled" : null,
        created_by_policy_id: heldDecision?.matched_policy_id ?? null,
      })
      .returning();
    if (heldDecision) {
      const approval_request_id = await insertApprovalRequest(created!, heldDecision);
      return c.json({ ...serializeDraft(created!), status: "pending_approval", approval_request_id }, 202);
    }
    return c.json(serializeDraft(created!), 201);
  },
);

// PATCH /v1/drafts/:id — edit a saved draft
approvals.patch(
  "/v1/drafts/:id",
  requireAuth(),
  requireScope("drafts:create"),
  zValidator("json", UpdateDraftSchema),
  async (c) => {
    const p = c.get("principal")!;
    const draftId = c.req.param("id");
    const rows = await db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId)).limit(1);
    const draft = rows[0];
    if (!draft) throw Errors.notFound("Draft not found");
    await checkInboxAccess(p, draft.org_id, draft.inbox_id);
    const body = c.req.valid("json");

    // Scheduling: reschedule (future date), or cancel (null).
    // Held drafts (pending_approval / rejected / expired / sent) must not be
    // flipped into the scheduled-dispatch pipeline — that would bypass human approval.
    let scheduleUpdate: { send_at?: Date | null; send_status?: "scheduled" | null; state?: "pending_approval"; created_by_policy_id?: string | null } = {};
    let heldDecision: PolicyDecision | null = null;
    if (body.send_at !== undefined) {
      if (body.send_at === null) {
        scheduleUpdate = { send_at: null, send_status: null };
      } else {
        if (draft.state !== "draft") {
          throw Errors.conflict(`Cannot schedule a draft in state ${draft.state}`);
        }
        const at = new Date(body.send_at);
        if (at.getTime() <= Date.now()) throw Errors.validation("send_at must be in the future");
        // Gate the scheduled send on the approval policy (the worker sweep never
        // re-checks). Evaluate against the post-patch recipients/subject/body.
        const decision = await draftPolicyDecision({
          agent_id: draft.agent_id ?? null,
          inbox_id: draft.inbox_id,
          org_id: draft.org_id,
          to_addresses: body.to ?? draft.to_addresses,
          cc_addresses: body.cc !== undefined ? body.cc ?? [] : draft.cc_addresses,
          bcc_addresses: body.bcc !== undefined ? body.bcc ?? [] : draft.bcc_addresses,
          subject: body.subject ?? draft.subject,
          text_body: body.text ?? draft.text_body,
          html_body: body.html ?? draft.html_body,
        });
        if (decision.effect === "deny") throw Errors.forbidden(decision.reason ?? "Send denied by approval policy");
        if (decision.effect === "require_approval") {
          heldDecision = decision;
          scheduleUpdate = { send_at: null, send_status: null, state: "pending_approval", created_by_policy_id: decision.matched_policy_id ?? null };
        } else {
          scheduleUpdate = { send_at: at, send_status: "scheduled" };
        }
      }
    }

    const [updated] = await db
      .update(schema.drafts)
      .set({
        ...(body.to !== undefined ? { to_addresses: body.to } : {}),
        ...(body.cc !== undefined ? { cc_addresses: body.cc ?? [] } : {}),
        ...(body.bcc !== undefined ? { bcc_addresses: body.bcc ?? [] } : {}),
        ...(body.subject !== undefined ? { subject: body.subject } : {}),
        ...(body.text !== undefined ? { text_body: body.text } : {}),
        ...(body.html !== undefined ? { html_body: body.html } : {}),
        ...scheduleUpdate,
      })
      .where(eq(schema.drafts.id, draftId))
      .returning();
    if (heldDecision) {
      const approval_request_id = await insertApprovalRequest(updated!, heldDecision);
      return c.json({ ...serializeDraft(updated!), status: "pending_approval", approval_request_id }, 202);
    }
    return c.json(serializeDraft(updated!));
  },
);

// DELETE /v1/drafts/:id — delete a saved draft
approvals.delete("/v1/drafts/:id", requireAuth(), requireScope("drafts:create"), async (c) => {
  const p = c.get("principal")!;
  const draftId = c.req.param("id");
  const rows = await db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId)).limit(1);
  const draft = rows[0];
  if (!draft) throw Errors.notFound("Draft not found");
  await checkInboxAccess(p, draft.org_id, draft.inbox_id);
  await db.delete(schema.drafts).where(eq(schema.drafts.id, draftId));
  return c.json({ deleted: true, id: draftId });
});

// POST /v1/drafts/:id/send — send a saved draft immediately. Runs the approval
// policy first: a saved-draft send is still a send and must not bypass approval.
approvals.post("/v1/drafts/:id/send", requireAuth(), requireScope("drafts:create"), async (c) => {
  const p = c.get("principal")!;
  const draftId = c.req.param("id");
  const rows = await db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId)).limit(1);
  const draft = rows[0];
  if (!draft) throw Errors.notFound("Draft not found");
  await checkInboxAccess(p, draft.org_id, draft.inbox_id);
  if (draft.state !== "draft") throw Errors.validation("Only saved drafts can be sent directly");

  // Approval gate — same policy as a direct send. Closes the save-then-send bypass.
  const decision = await draftPolicyDecision(draft);
  if (decision.effect === "deny") {
    throw Errors.forbidden(decision.reason ?? "Send denied by approval policy");
  }
  if (decision.effect === "require_approval") {
    const approval_request_id = await holdDraftForApproval(draft, decision);
    const held = (await db.select().from(schema.drafts).where(eq(schema.drafts.id, draftId)).limit(1))[0]!;
    return c.json({ ...serializeDraft(held), status: "pending_approval", approval_request_id }, 202);
  }

  const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, draft.inbox_id)).limit(1))[0]!;
  const message = await createOutboundMessage({
    inbox,
    principal: p,
    body: {
      to: draft.to_addresses,
      cc: draft.cc_addresses,
      bcc: draft.bcc_addresses,
      subject: draft.subject,
      text: draft.text_body ?? "",
      html: draft.html_body ?? undefined,
      reply_to_message_id: draft.reply_to_message_id ?? undefined,
    },
    replyToMessageId: draft.reply_to_message_id ?? undefined,
  });
  await enqueue(QUEUES.outbound, { message_id: message.id }, { jobId: message.id });
  await db.update(schema.drafts).set({ state: "sent", decided_at: new Date() }).where(eq(schema.drafts.id, draftId));
  return c.json(serializeMessage(message), 201);
});

// POST /v1/drafts/:id/approve — human approves, sends immediately
approvals.post("/v1/drafts/:id/approve", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const draftId = c.req.param("id");
  const draft = await loadDraft(draftId, p);
  if (!canApproveFor(p, draft.agent_id)) {
    throw Errors.forbidden("Approver role required for this draft");
  }
  if (draft.state !== "pending_approval") {
    throw Errors.conflict(`Draft is already ${draft.state}`);
  }

  // Apply optional edits
  const body = await c.req.json().catch(() => ({})) as z.infer<typeof UpdateDraftSchema>;
  const to = body.to ?? draft.to_addresses;
  const cc = body.cc ?? draft.cc_addresses;
  const bcc = body.bcc ?? draft.bcc_addresses;
  const subject = body.subject ?? draft.subject;
  const text = body.text ?? draft.text_body ?? "";
  const html = body.html ?? draft.html_body ?? "";

  const inbox = (await db.select().from(schema.inboxes).where(eq(schema.inboxes.id, draft.inbox_id)).limit(1))[0]!;

  // Create the actual outbound message and enqueue send
  const message = await createOutboundMessage({
    inbox,
    principal: { ...p, agent_id: draft.agent_id },
    body: {
      to,
      cc: cc.length ? cc : undefined,
      bcc: bcc.length ? bcc : undefined,
      subject,
      text,
      html,
      reply_to_message_id: draft.reply_to_message_id ?? undefined,
    },
    replyToMessageId: draft.reply_to_message_id ?? undefined,
  });
  await enqueue(QUEUES.outbound, { message_id: message.id, draft_id: draft.id }, { jobId: message.id });

  // Update draft + approval request state
  await db
    .update(schema.drafts)
    .set({ state: "sent", decided_at: new Date(), decided_by: p.id })
    .where(eq(schema.drafts.id, draft.id));
  await db
    .update(schema.approval_requests)
    .set({ status: "executed", decided_by: p.id, decided_at: new Date() })
    .where(and(eq(schema.approval_requests.draft_id, draft.id), eq(schema.approval_requests.status, "pending")));

  // ── Webhook events (G9): draft.approved + draft.sent ──
  const draftApprovedWebhook: WebhookJob = {
    org_id: draft.org_id,
    inbox_id: draft.inbox_id,
    event: "draft.approved",
    payload: { draft_id: draft.id, decided_by: p.id },
  };
  await enqueue(QUEUES.webhooks, draftApprovedWebhook).catch(() => {});
  await publishEvent(makeEvent("draft.approved", draft.inbox_id, draft.org_id, draftApprovedWebhook.payload)).catch(() => {});
  const draftSentWebhook: WebhookJob = {
    org_id: draft.org_id,
    inbox_id: draft.inbox_id,
    event: "draft.sent",
    payload: { draft_id: draft.id, message_id: message.id },
  };
  await enqueue(QUEUES.webhooks, draftSentWebhook).catch(() => {});
  await publishEvent(makeEvent("draft.sent", draft.inbox_id, draft.org_id, draftSentWebhook.payload)).catch(() => {});

  await auditFromPrincipal(p, "draft.approve", "draft", draft.id, { message_id: message.id });
  return c.json({ ...serializeMessage(message), approval: "approved_and_sent" }, 200);
});

// POST /v1/drafts/:id/reject — human rejects
approvals.post(
  "/v1/drafts/:id/reject",
  requireAuth(),
  requireHuman(),
  zValidator("json", z.object({ reason: z.string().optional() }).optional()),
  async (c) => {
    const p = c.get("principal")!;
    const draftId = c.req.param("id");
    const draft = await loadDraft(draftId, p);
    if (!canApproveFor(p, draft.agent_id)) {
      throw Errors.forbidden("Approver role required for this draft");
    }
    if (draft.state !== "pending_approval") throw Errors.conflict(`Draft is already ${draft.state}`);
    const body = c.req.valid("json") ?? { reason: undefined };

    await db
      .update(schema.drafts)
      .set({ state: "rejected", decided_at: new Date(), decided_by: p.id })
      .where(eq(schema.drafts.id, draft.id));
    await db
      .update(schema.approval_requests)
      .set({ status: "rejected", decided_by: p.id, decided_at: new Date(), reason: body?.reason ?? null })
      .where(and(eq(schema.approval_requests.draft_id, draft.id), eq(schema.approval_requests.status, "pending")));

    // ── Webhook event (G9): draft.rejected ──
    const draftRejectedWebhook: WebhookJob = {
      org_id: draft.org_id,
      inbox_id: draft.inbox_id,
      event: "draft.rejected",
      payload: { draft_id: draft.id, decided_by: p.id, reason: body?.reason ?? null },
    };
    await enqueue(QUEUES.webhooks, draftRejectedWebhook).catch(() => {});
    await publishEvent(makeEvent("draft.rejected", draft.inbox_id, draft.org_id, draftRejectedWebhook.payload)).catch(() => {});

    await auditFromPrincipal(p, "draft.reject", "draft", draft.id, { reason: body?.reason ?? null });
    return c.json({ id: draft.id, state: "rejected" });
  },
);

// POST /v1/drafts/:id/edit — human edits a pending draft before deciding
approvals.post("/v1/drafts/:id/edit", requireAuth(), requireHuman(), zValidator("json", UpdateDraftSchema), async (c) => {
  const p = c.get("principal")!;
  const draftId = c.req.param("id");
  const draft = await loadDraft(draftId, p);
  if (!canApproveFor(p, draft.agent_id)) {
    throw Errors.forbidden("Approver role required for this draft");
  }
  if (draft.state !== "pending_approval") throw Errors.conflict(`Draft is already ${draft.state}`);
  const body = c.req.valid("json");

  const [updated] = await db
    .update(schema.drafts)
    .set({
      to_addresses: body.to ?? draft.to_addresses,
      cc_addresses: body.cc ?? draft.cc_addresses,
      bcc_addresses: body.bcc ?? draft.bcc_addresses,
      subject: body.subject ?? draft.subject,
      text_body: body.text ?? draft.text_body,
      html_body: body.html ?? draft.html_body,
    })
    .where(eq(schema.drafts.id, draft.id))
    .returning();
  await auditFromPrincipal(p, "draft.edit", "draft", draft.id);
  return c.json(serializeDraft(updated!));
});

// ── policies (human admin) ───────────────────────────────────────────────
approvals.get("/v1/policies", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const rows = await db
    .select()
    .from(schema.approval_policies)
    .where(eq(schema.approval_policies.org_id, p.org_id))
    .orderBy(desc(schema.approval_policies.updated_at));
  return c.json({ items: rows, total: rows.length });
});

const CreatePolicySchema = z.object({
  name: z.string().min(1),
  agent_id: z.string().nullable().optional(),
  scope: z.enum(["agent", "inbox", "org"]).default("org"),
  rules: z
    .array(
      z.object({
        conditions: z
          .array(
            z.object({
              field: z.string(),
              op: z.string().optional(),
              value: z.unknown().optional(),
            }),
          )
          .default([]),
        effect: z.enum(["require_approval", "allow", "deny"]),
        reason: z.string().optional(),
      }),
    )
    .default([]),
  default_effect: z.enum(["require_approval", "allow", "deny"]).default("require_approval"),
  auto_reject_after_minutes: z.number().int().positive().nullable().optional(),
  is_active: z.boolean().default(true),
});

/** Reject uncompilable subject_matches regexes at policy write time. */
function assertRulesRegexValid(rules: { conditions?: { field: string; value?: unknown }[] }[]) {
  for (const rule of rules) {
    for (const cond of rule.conditions ?? []) {
      if (cond.field === "subject_matches") {
        try {
          // eslint-disable-next-line no-new
          new RegExp(String(cond.value ?? ""));
        } catch (e) {
          throw Errors.validation(
            `Invalid subject_matches regex: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    }
  }
}

approvals.post("/v1/policies", requireAuth(), requireHuman(), zValidator("json", CreatePolicySchema), async (c) => {
  const p = c.get("principal")!;
  const body = c.req.valid("json");
  assertRulesRegexValid(body.rules);
  const id = `pol_${randomId().slice(0, 20)}`;
  const [created] = await db
    .insert(schema.approval_policies)
    .values({
      id,
      org_id: p.org_id,
      agent_id: body.agent_id ?? null,
      name: body.name,
      scope: body.scope,
      rules: body.rules as unknown as typeof schema.approval_policies.$inferInsert.rules,
      default_effect: body.default_effect,
      auto_reject_after_minutes: body.auto_reject_after_minutes ?? null,
      is_active: body.is_active,
    })
    .returning();
  await auditFromPrincipal(p, "policy.create", "approval_policy", id, { name: body.name });
  return c.json(created, 201);
});

approvals.patch("/v1/policies/:id", requireAuth(), requireHuman(), zValidator("json", CreatePolicySchema.partial()), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const body = c.req.valid("json");
  if (body.rules) assertRulesRegexValid(body.rules);
  const [updated] = await db
    .update(schema.approval_policies)
    .set({
      ...(body.name ? { name: body.name } : {}),
      ...(body.rules ? { rules: body.rules as unknown as typeof schema.approval_policies.$inferInsert.rules } : {}),
      ...(body.default_effect ? { default_effect: body.default_effect } : {}),
      ...(body.auto_reject_after_minutes !== undefined ? { auto_reject_after_minutes: body.auto_reject_after_minutes } : {}),
      ...(body.is_active !== undefined ? { is_active: body.is_active } : {}),
      updated_at: new Date(),
    })
    .where(and(eq(schema.approval_policies.id, id), eq(schema.approval_policies.org_id, p.org_id)))
    .returning();
  if (!updated) throw Errors.notFound("Policy not found");
  await auditFromPrincipal(p, "policy.update", "approval_policy", id);
  return c.json(updated);
});

approvals.delete("/v1/policies/:id", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  await db
    .delete(schema.approval_policies)
    .where(and(eq(schema.approval_policies.id, id), eq(schema.approval_policies.org_id, p.org_id)));
  await auditFromPrincipal(p, "policy.delete", "approval_policy", id);
  return c.json({ deleted: true, id });
});

// ── helpers ──────────────────────────────────────────────────────────────
async function loadDraft(id: string, p: AuthPrincipal) {
  const rows = await db.select().from(schema.drafts).where(eq(schema.drafts.id, id)).limit(1);
  const draft = rows[0];
  if (!draft) throw Errors.notFound("Draft not found");
  // Enforces org + pod + inbox_ids scoping on the draft's inbox.
  await checkInboxAccess(p, draft.org_id, draft.inbox_id);
  return draft;
}
