import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, count, desc, eq, or, isNull } from "drizzle-orm";
import { db, schema } from "@myronai/db";
import {
  generateDkimKeyPair,
  encryptSecret,
  decryptSecret,
  publicKeyForDns,
  verifyDomainDns,
  expectedRecords,
  getUsageSummary,
  getPlan,
  checkQuota,
  publishEvent,
  makeEvent,
  auditFromPrincipal,
  type QuotaMetric,
} from "@myronai/core";
import { enqueue, QUEUES } from "@myronai/queue";
import { requireAuth, requireHuman, requireRole, requireScope, type AuthPrincipal } from "../lib/auth.js";
import { assertAdmin } from "../lib/auth.js";
import { Errors } from "../lib/errors.js";
import { parsePagination } from "../lib/http.js";

type Vars = { principal: AuthPrincipal };
export const admin = new Hono<{ Variables: Vars }>();

/** Strip DKIM private keys from domain rows before serializing to clients. */
export function redactDomain<T extends Record<string, unknown>>(row: T): Omit<T, "dkim_private_key" | "dkim_previous_private_key"> {
  const {
    dkim_private_key: _pk,
    dkim_previous_private_key: _ppk,
    ...safe
  } = row as T & { dkim_private_key?: unknown; dkim_previous_private_key?: unknown };
  return safe;
}

// GET /v1/admin/domains
admin.get("/v1/admin/domains", requireAuth(), requireScope("domains:manage"), async (c) => {
  const p = c.get("principal")!;
  // Pod isolation: a pod-scoped key sees only its pod's domains + org-level
  // (shared) domains — never another pod's domains (which carry DKIM keys).
  const rows = await db
    .select()
    .from(schema.domains)
    .where(
      and(
        eq(schema.domains.org_id, p.org_id),
        p.pod_id != null ? or(eq(schema.domains.pod_id, p.pod_id), isNull(schema.domains.pod_id)) : undefined,
      ),
    );
  return c.json({ items: rows.map((r) => redactDomain(r as Record<string, unknown>)), total: rows.length });
});

/** For a pod-scoped key, a domain must be in its pod or org-level (shared). */
function assertDomainPod(p: AuthPrincipal, domainPodId: string | null) {
  if (p.pod_id != null && domainPodId != null && domainPodId !== p.pod_id) {
    throw Errors.notFound("Domain not found");
  }
}

// POST /v1/admin/domains — add a domain (admin)
admin.post(
  "/v1/admin/domains",
  requireAuth(),
  requireHuman(),
  zValidator("json", z.object({ name: z.string().min(1), outbound_provider: z.string().optional() })),
  async (c) => {
    const p = c.get("principal")!;
    assertAdmin(c);
    const body = c.req.valid("json");

    // Generate a DKIM keypair for the domain
    const { privateKey, publicKey } = generateDkimKeyPair();
    const publicKeyDns = publicKeyForDns(publicKey);

    const id = `dom_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const [created] = await db
      .insert(schema.domains)
      .values({
        id,
        org_id: p.org_id,
        name: body.name,
        dkim_private_key: encryptSecret(privateKey),
        dkim_public_key: publicKey,
        outbound_provider: (body.outbound_provider as "resend" | "ses" | "postmark" | "log") ?? "log",
        is_default: false,
      })
      .returning();

    const safe = redactDomain(created! as Record<string, unknown>);
    return c.json({ ...safe, dns_records: expectedRecords(body.name, "myronai", publicKeyDns, (body.outbound_provider as never) ?? "log") }, 201);
  },
);

// POST /v1/admin/domains/:id/verify-dns — check SPF/DKIM/DMARC + update status
admin.post("/v1/admin/domains/:id/verify-dns", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
    .limit(1);
  const domain = rows[0];
  if (!domain) throw Errors.notFound("Domain not found");
  assertDomainPod(p, domain.pod_id);

  const publicKeyDns = domain.dkim_public_key ? publicKeyForDns(domain.dkim_public_key) : "";
  const result = await verifyDomainDns(domain.name, domain.dkim_selector, publicKeyDns, (domain.outbound_provider as never) ?? "log");

  const wasVerified = domain.spf_ok && domain.dkim_ok && domain.dmarc_ok;
  const nowVerified = result.spf.matches && result.dkim.matches && result.dmarc.matches;

  await db
    .update(schema.domains)
    .set({
      spf_ok: result.spf.matches,
      dkim_ok: result.dkim.matches,
      dmarc_ok: result.dmarc.matches,
      last_checked_at: new Date(),
      dns_records: {
        spf: result.spf,
        dkim: result.dkim,
        dmarc: result.dmarc,
        mx: result.mx,
      },
    })
    .where(eq(schema.domains.id, id));

  await auditFromPrincipal(p, "domain.verify", "domain", id, {
    spf_ok: result.spf.matches,
    dkim_ok: result.dkim.matches,
    dmarc_ok: result.dmarc.matches,
  });

  // Emit domain.verified once, on the transition to fully verified.
  if (nowVerified && !wasVerified) {
    const payload = { domain_id: domain.id, domain: domain.name };
    await enqueue(QUEUES.webhooks, { org_id: domain.org_id, inbox_id: null, event: "domain.verified", payload }).catch(() => {});
    await publishEvent(makeEvent("domain.verified", "", domain.org_id, payload)).catch(() => {});
  }

  return c.json({
    domain: domain.name,
    checks: result,
    expected: expectedRecords(domain.name, domain.dkim_selector, publicKeyDns, (domain.outbound_provider as never) ?? "log", domain.return_path_domain),
  });
});

// GET /v1/admin/domains/:id/records — the TXT records to publish
admin.get("/v1/admin/domains/:id/records", requireAuth(), requireScope("domains:manage"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
    .limit(1);
  const domain = rows[0];
  if (!domain) throw Errors.notFound("Domain not found");
  assertDomainPod(p, domain.pod_id);
  const publicKeyDns = domain.dkim_public_key ? publicKeyForDns(domain.dkim_public_key) : "";
  return c.json({ records: expectedRecords(domain.name, domain.dkim_selector, publicKeyDns, (domain.outbound_provider as never) ?? "log", domain.return_path_domain) });
});

// GET /v1/admin/domains/:id/zone-file — expected records as a BIND zone file.
admin.get("/v1/admin/domains/:id/zone-file", requireAuth(), requireScope("domains:manage"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
    .limit(1);
  const domain = rows[0];
  if (!domain) throw Errors.notFound("Domain not found");
  assertDomainPod(p, domain.pod_id);
  const publicKeyDns = domain.dkim_public_key ? publicKeyForDns(domain.dkim_public_key) : "";
  const rec = expectedRecords(domain.name, domain.dkim_selector, publicKeyDns, (domain.outbound_provider as never) ?? "log", domain.return_path_domain);

  const fqdn = (h: string) => (h.endsWith(".") ? h : `${h}.`);
  const txt = (host: string, value: string) => `${fqdn(host)}\t3600\tIN\tTXT\t"${value.replace(/"/g, '\\"')}"`;
  const lines = [
    `; MyronAI DNS zone for ${domain.name}`,
    `$ORIGIN ${fqdn(domain.name)}`,
    `$TTL 3600`,
    txt(rec.spf.host, rec.spf.value),
    txt(rec.dkim.host, rec.dkim.value),
    txt(rec.dmarc.host, rec.dmarc.value),
  ];
  if ("returnPath" in rec && rec.returnPath) {
    const rp = rec.returnPath as { type: string; host: string; value: string };
    lines.push(`${fqdn(rp.host)}\t3600\tIN\t${rp.type}\t${fqdn(rp.value)}`);
  }
  return new Response(lines.join("\n") + "\n", {
    headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": `attachment; filename="${domain.name}.zone"` },
  });
});

// GET /v1/admin/audit
admin.get("/v1/admin/audit", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  assertAdmin(c);
  const { limit } = parsePagination(c, { defLimit: 100, maxLimit: 500 });
  const rows = await db
    .select()
    .from(schema.audit_log)
    .where(eq(schema.audit_log.org_id, p.org_id))
    .orderBy(desc(schema.audit_log.created_at))
    .limit(limit);
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/admin/stats — overview counters (SQL aggregates, not full-table select)
admin.get("/v1/admin/stats", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const [inboxCount] = await db
    .select({ c: count() })
    .from(schema.inboxes)
    .where(eq(schema.inboxes.org_id, p.org_id));
  const [agentCount] = await db
    .select({ c: count() })
    .from(schema.agents)
    .where(eq(schema.agents.org_id, p.org_id));
  const [pendingApprovals] = await db
    .select({ c: count() })
    .from(schema.approval_requests)
    .where(and(eq(schema.approval_requests.org_id, p.org_id), eq(schema.approval_requests.status, "pending")));
  const [pendingDrafts] = await db
    .select({ c: count() })
    .from(schema.drafts)
    .where(and(eq(schema.drafts.org_id, p.org_id), eq(schema.drafts.state, "pending_approval")));
  const [msgCount] = await db
    .select({ c: count() })
    .from(schema.messages)
    .where(eq(schema.messages.org_id, p.org_id));

  return c.json({
    inboxes: inboxCount?.c ?? 0,
    agents: agentCount?.c ?? 0,
    messages: msgCount?.c ?? 0,
    pending_approvals: pendingApprovals?.c ?? 0,
    pending_drafts: pendingDrafts?.c ?? 0,
  });
});

// ── billing & usage ────────────────────────────────────────────────────────

// GET /v1/admin/usage — current period usage summary + plan
admin.get("/v1/admin/usage", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const summary = await getUsageSummary(p.org_id);
  return c.json(summary);
});

// GET /v1/admin/plan — current plan for the org
admin.get("/v1/admin/plan", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const plan = await getPlan(p.org_id);
  return c.json({ plan });
});

// PUT /v1/admin/plan — set/update the org's plan (admin only)
admin.put(
  "/v1/admin/plan",
  requireAuth(),
  requireHuman(),
  zValidator(
    "json",
    z.object({
      name: z.string().min(1),
      monthly_inboxes_limit: z.number().int().positive().nullable().optional(),
      monthly_messages_limit: z.number().int().positive().nullable().optional(),
      monthly_storage_mb: z.number().int().positive().nullable().optional(),
      stripe_customer_id: z.string().optional(),
      stripe_subscription_id: z.string().optional(),
      current_period_start: z.string().datetime().optional(),
      current_period_end: z.string().datetime().optional(),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    assertAdmin(c);
    const body = c.req.valid("json");

    // Upsert: one active plan per org
    const existing = await getPlan(p.org_id);
    if (existing) {
      const [updated] = await db
        .update(schema.plans)
        .set({
          name: body.name,
          monthly_inboxes_limit: body.monthly_inboxes_limit ?? null,
          monthly_messages_limit: body.monthly_messages_limit ?? null,
          monthly_storage_mb: body.monthly_storage_mb ?? null,
          stripe_customer_id: body.stripe_customer_id ?? null,
          stripe_subscription_id: body.stripe_subscription_id ?? null,
          current_period_start: body.current_period_start ? new Date(body.current_period_start) : null,
          current_period_end: body.current_period_end ? new Date(body.current_period_end) : null,
          updated_at: new Date(),
        })
        .where(eq(schema.plans.id, existing.id))
        .returning();
      return c.json({ plan: updated });
    }

    const [created] = await db
      .insert(schema.plans)
      .values({
        id: `plan_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
        org_id: p.org_id,
        name: body.name,
        monthly_inboxes_limit: body.monthly_inboxes_limit ?? null,
        monthly_messages_limit: body.monthly_messages_limit ?? null,
        monthly_storage_mb: body.monthly_storage_mb ?? null,
        stripe_customer_id: body.stripe_customer_id ?? null,
        stripe_subscription_id: body.stripe_subscription_id ?? null,
        current_period_start: body.current_period_start ? new Date(body.current_period_start) : null,
        current_period_end: body.current_period_end ? new Date(body.current_period_end) : null,
      })
      .returning();
    return c.json({ plan: created }, 201);
  },
);

// GET /v1/admin/quota/:metric — check a specific quota
admin.get("/v1/admin/quota/:metric", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const metric = c.req.param("metric") as QuotaMetric;
  const check = await checkQuota(p.org_id, metric);
  return c.json(check);
});

// ── Event log (high-volume, opt-in) ─────────────────────────────────────────

// GET /v1/admin/events — query the event_log
admin.get("/v1/admin/events", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const category = c.req.query("category");
  const { limit } = parsePagination(c, { defLimit: 100, maxLimit: 500 });
  const conds = [eq(schema.event_log.org_id, p.org_id)];
  if (category) conds.push(eq(schema.event_log.category, category));
  const rows = await db
    .select()
    .from(schema.event_log)
    .where(and(...conds))
    .orderBy(desc(schema.event_log.created_at))
    .limit(limit);
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/admin/audit-settings — current audit/event settings
admin.get("/v1/admin/audit-settings", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const [org] = await db.select({ settings: schema.orgs.settings }).from(schema.orgs).where(eq(schema.orgs.id, p.org_id)).limit(1);
  const settings = (org?.settings ?? {}) as { audit?: Record<string, unknown> };
  return c.json({
    message_events_enabled: (settings.audit as { message_events_enabled?: boolean })?.message_events_enabled ?? false,
    api_access_log_enabled: (settings.audit as { api_access_log_enabled?: boolean })?.api_access_log_enabled ?? false,
    message_event_retention_days: (settings.audit as { message_event_retention_days?: number })?.message_event_retention_days ?? 90,
    api_access_retention_days: (settings.audit as { api_access_retention_days?: number })?.api_access_retention_days ?? 30,
  });
});

// PATCH /v1/admin/audit-settings — toggle high-volume logging
admin.patch(
  "/v1/admin/audit-settings",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      message_events_enabled: z.boolean().optional(),
      api_access_log_enabled: z.boolean().optional(),
      message_event_retention_days: z.number().int().positive().optional(),
      api_access_retention_days: z.number().int().positive().optional(),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, p.org_id)).limit(1);
    if (!org) throw Errors.notFound("Org not found");
    const settings = (org.settings ?? {}) as { audit?: Record<string, unknown> };
    const prev = { ...(settings.audit ?? {}) };
    settings.audit = { ...(settings.audit ?? {}), ...body };
    await db.update(schema.orgs).set({ settings }).where(eq(schema.orgs.id, p.org_id));
    await auditFromPrincipal(p, "audit_settings.change", "org", p.org_id, { before: prev, after: settings.audit });
    return c.json({ settings: settings.audit });
  },
);

// POST /v1/admin/domains/:id/catch-all — set the catch-all inbox for a domain
admin.post(
  "/v1/admin/domains/:id/catch-all",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator("json", z.object({ inbox_id: z.string().nullable() })),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    const body = c.req.valid("json");
    // When setting a catch-all inbox, require same-org + same-domain ownership.
    if (body.inbox_id != null) {
      const inboxRows = await db
        .select()
        .from(schema.inboxes)
        .where(eq(schema.inboxes.id, body.inbox_id))
        .limit(1);
      const inbox = inboxRows[0];
      if (!inbox || inbox.org_id !== p.org_id || inbox.domain_id !== id) {
        throw Errors.notFound("Inbox not found");
      }
    }
    const [updated] = await db
      .update(schema.domains)
      .set({ catch_all_inbox_id: body.inbox_id })
      .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
      .returning();
    if (!updated) throw Errors.notFound("Domain not found");
    await auditFromPrincipal(p, "domain.catch_all", "domain", id, { catch_all_inbox_id: body.inbox_id });
    return c.json({ id: updated.id, catch_all_inbox_id: updated.catch_all_inbox_id });
  },
);

// PATCH /v1/admin/domains/:id — update mutable domain fields
// (outbound_provider, is_default, return_path_domain)
admin.patch(
  "/v1/admin/domains/:id",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      outbound_provider: z.enum(["resend", "ses", "postmark", "mailgun", "sendgrid", "brevo", "smtp", "cloudflare", "log"]).optional(),
      is_default: z.boolean().optional(),
      return_path_domain: z.string().nullable().optional(),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const id = c.req.param("id");
    const body = c.req.valid("json");

    // If setting is_default=true, clear the flag on all other domains in the org.
    if (body.is_default === true) {
      await db
        .update(schema.domains)
        .set({ is_default: false })
        .where(eq(schema.domains.org_id, p.org_id));
    }

    const [updated] = await db
      .update(schema.domains)
      .set({
        ...(body.outbound_provider !== undefined ? { outbound_provider: body.outbound_provider } : {}),
        ...(body.is_default !== undefined ? { is_default: body.is_default } : {}),
        ...(body.return_path_domain !== undefined ? { return_path_domain: body.return_path_domain } : {}),
      })
      .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
      .returning();
    if (!updated) throw Errors.notFound("Domain not found");
    return c.json(redactDomain(updated as Record<string, unknown>));
  },
);

// POST /v1/admin/domains/:id/rotate-dkim — generate a new DKIM keypair with a
// new selector. The previous selector stays active (dkim_previous_*) for a
// grace period so already-published records keep validating.
admin.post("/v1/admin/domains/:id/rotate-dkim", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.id, id), eq(schema.domains.org_id, p.org_id)))
    .limit(1);
  const domain = rows[0];
  if (!domain) throw Errors.notFound("Domain not found");
  assertDomainPod(p, domain.pod_id);

  const { privateKey, publicKey } = generateDkimKeyPair();
  const newSelector = `myronai${Date.now().toString(36).slice(-4)}`; // e.g. myronaia1b2

  const [updated] = await db
    .update(schema.domains)
    .set({
      // Save the old selector for the grace window
      dkim_previous_selector: domain.dkim_selector,
      // The current key is already in stored form (encrypted or legacy plaintext).
      // Normalize via decrypt→encrypt so legacy plaintext gets encrypted on move
      // while an already-encrypted value is not double-wrapped.
      dkim_previous_private_key: domain.dkim_private_key
        ? encryptSecret(decryptSecret(domain.dkim_private_key))
        : domain.dkim_private_key,
      dkim_previous_public_key: domain.dkim_public_key,
      dkim_rotated_at: new Date(),
      // Promote the new key
      dkim_selector: newSelector,
      dkim_private_key: encryptSecret(privateKey),
      dkim_public_key: publicKey,
      // DNS will need re-verification
      dkim_ok: false,
    })
    .where(eq(schema.domains.id, id))
    .returning();

  const graceDays = Number(process.env.DKIM_ROTATION_GRACE_DAYS ?? "14");
  await auditFromPrincipal(p, "domain.dkim_rotate", "domain", id, {
    new_selector: newSelector,
    previous_selector: domain.dkim_selector,
  });
  return c.json({
    domain: updated!.name,
    new_selector: newSelector,
    previous_selector: domain.dkim_selector,
    grace_days: graceDays,
    new_dns_record: `v=DKIM1; k=rsa; p=${publicKeyForDns(publicKey)}`,
    note: `Publish the new TXT at ${newSelector}._domainkey.${domain.name}. The old selector (${domain.dkim_selector}) stays valid for ${graceDays} days; retire it after.`,
  });
});

// ── DMARC reports ────────────────────────────────────────────────────────────
admin.get("/v1/admin/dmarc-reports", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const domain = c.req.query("domain");
  const conds = [eq(schema.dmarc_reports.org_id, p.org_id)];
  if (domain) conds.push(eq(schema.dmarc_reports.domain, domain));
  const rows = await db
    .select({
      id: schema.dmarc_reports.id,
      domain: schema.dmarc_reports.domain,
      reporting_org: schema.dmarc_reports.reporting_org,
      report_id: schema.dmarc_reports.report_id,
      begin_date: schema.dmarc_reports.begin_date,
      end_date: schema.dmarc_reports.end_date,
      total_messages: schema.dmarc_reports.total_messages,
      passed_spf: schema.dmarc_reports.passed_spf,
      passed_dkim: schema.dmarc_reports.passed_dkim,
      failed: schema.dmarc_reports.failed,
      received_at: schema.dmarc_reports.received_at,
    })
    .from(schema.dmarc_reports)
    .where(and(...conds))
    .orderBy(desc(schema.dmarc_reports.received_at))
    .limit(200);
  return c.json({ items: rows, total: rows.length });
});

// GET /v1/admin/dmarc-reports/:id — full report including records
admin.get("/v1/admin/dmarc-reports/:id", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  const rows = await db
    .select()
    .from(schema.dmarc_reports)
    .where(and(eq(schema.dmarc_reports.id, id), eq(schema.dmarc_reports.org_id, p.org_id)))
    .limit(1);
  if (!rows[0]) throw Errors.notFound("DMARC report not found");
  return c.json(rows[0]);
});

// ── Suppressions (bounce/complaint list) ─────────────────────────────────────
admin.get("/v1/admin/suppressions", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const reason = c.req.query("reason");
  const conds = [eq(schema.suppressions.org_id, p.org_id)];
  if (reason) conds.push(eq(schema.suppressions.reason, reason as "hard_bounce" | "soft_bounce" | "complaint" | "manual" | "spam"));
  const rows = await db
    .select()
    .from(schema.suppressions)
    .where(and(...conds))
    .orderBy(desc(schema.suppressions.created_at))
    .limit(500);
  return c.json({ items: rows, total: rows.length });
});

admin.post(
  "/v1/admin/suppressions",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      recipient_email: z.string().email(),
      reason: z.enum(["hard_bounce", "soft_bounce", "complaint", "manual", "spam"]),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    const id = `sup_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const [created] = await db
      .insert(schema.suppressions)
      .values({
        id,
        org_id: p.org_id,
        recipient_email: body.recipient_email.toLowerCase(),
        reason: body.reason,
        source: "manual",
      })
      .returning();
    return c.json(created, 201);
  },
);

admin.delete("/v1/admin/suppressions/:id", requireAuth(), requireRole("owner", "admin"), async (c) => {
  const p = c.get("principal")!;
  const id = c.req.param("id");
  await db
    .delete(schema.suppressions)
    .where(and(eq(schema.suppressions.id, id), eq(schema.suppressions.org_id, p.org_id)));
  await auditFromPrincipal(p, "suppression.delete", "suppression", id);
  return c.json({ deleted: true, id });
});

// ── Org settings ─────────────────────────────────────────────────────────────
// GET /v1/admin/org-settings — typed org settings (audit + retention + notifications)
admin.get("/v1/admin/org-settings", requireAuth(), requireHuman(), async (c) => {
  const p = c.get("principal")!;
  const [org] = await db.select({ settings: schema.orgs.settings }).from(schema.orgs).where(eq(schema.orgs.id, p.org_id)).limit(1);
  const settings = (org?.settings ?? {}) as Record<string, unknown>;
  return c.json({
    audit: (settings.audit as Record<string, unknown>) ?? {},
    retention: (settings.retention as Record<string, unknown>) ?? { default_days: null },
    notifications: (settings.notifications as Record<string, unknown>) ?? {},
  });
});

admin.patch(
  "/v1/admin/org-settings",
  requireAuth(),
  requireRole("owner", "admin"),
  zValidator(
    "json",
    z.object({
      retention: z.object({ default_days: z.number().int().positive().nullable() }).optional(),
      notifications: z.record(z.unknown()).optional(),
    }),
  ),
  async (c) => {
    const p = c.get("principal")!;
    const body = c.req.valid("json");
    const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, p.org_id)).limit(1);
    if (!org) throw Errors.notFound("Org not found");
    const settings = (org.settings ?? {}) as Record<string, Record<string, unknown>>;
    if (body.retention) settings.retention = { ...(settings.retention ?? {}), ...body.retention };
    if (body.notifications) settings.notifications = { ...(settings.notifications ?? {}), ...body.notifications };
    await db.update(schema.orgs).set({ settings: settings as Record<string, unknown> }).where(eq(schema.orgs.id, p.org_id));
    return c.json({ settings });
  },
);
