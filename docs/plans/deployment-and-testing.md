# Plan: Deployment (Kubernetes) & End-to-End Mail Testing

**Status:** Phase A (Helm chart) shipped; Phase B (e2e mail-flow) shipped as `tests/src/mailflow.test.ts`; Phases C/D pending
**Owner:** —

**Shipped — Phase A (`charts/myronai/`)**
- Umbrella chart: Chart.yaml + values.yaml (contract) + values-prod.yaml + `_helpers.tpl`; 16 templates (api/web/worker/smtp/mcp Deployments+Services, Ingress, migrate Job, Secret, ConfigMap, ServiceAccount, NOTES) + `docs/deploy/kubernetes.md`.
- SMTP on **port 25** via a dedicated L4 `Service type=LoadBalancer|NodePort` with `externalTrafficPolicy: Local` (client-IP for SPF/DNSBL) + per-target annotations (AWS-NLB / GKE / MetalLB). NOT behind Ingress.
- Datastores external-by-default (bundled postgresql/valkey/minio subcharts opt-in). Secrets via `existingSecret` or inline-create; `betterAuthSecret` + `databaseUrl` are `{{ fail }}`-gated so a config-incomplete install refuses to render.
- `helm lint` + `helm template` (default+secret / existingSecret / values-prod) all pass on helm v4.
- Two critical bugs the adversarial review caught + fixed before merge: (1) non-root smtp pod couldn't bind :25 (`CAP_NET_BIND_SERVICE` was dropped) → crashloop; (2) migrate pre-install hook referenced a Secret/ConfigMap that weren't yet hooks → `CreateContainerConfigError`, install aborts.
- **Known trade-off:** the Secret+ConfigMap are pre-install hooks (weighted before the migrate Job), so they orphan on `helm uninstall` and aren't in `helm get manifest`. Acceptable for alpha; revisit if it bites.
- **Not yet done:** a real `kind`-based install smoke test (only lint/template verified) — the Phase A DoD's cluster validation remains.

**Decisions (locked)**
- Helm chart's SMTP LoadBalancer supports **all three targets**: AWS (EKS/NLB), GKE/generic cloud, and bare-metal (MetalLB, with a NodePort fallback for port 25). Client-IP preservation via `externalTrafficPolicy: Local` (proxy-protocol as a documented alternative for NLB).
**Scope:** packaging MyronAI for Kubernetes, a real end-to-end mail-flow test harness, an optional self-hosted direct-delivery MTA recipe, and a deliverability checklist. Spam/virus scanning is a **separate** plan: [spam-protection.md](spam-protection.md). The Rspamd/ClamAV compose profile lives there and is only cross-referenced here.

---

## 1. Summary & goals

Today MyronAI ships as Docker Compose (`docker/docker-compose.yml`, `docker-compose.test.yml`) + a `Dockerfile`. It runs on k8s *architecturally* but there are **no manifests**, and the one real wrinkle — `smtp-inbound` needs to accept connections on **port 25 from the public internet**, which an HTTP Ingress can't do — is undocumented. There's also no test that proves a message actually flows in one end and out the other against a running stack.

**Goals**
- A Helm chart that deploys the whole stack, correctly exposing SMTP on 25 via an L4 `LoadBalancer` (not Ingress).
- A scripted, real **e2e mail-flow test** (inbound receive + outbound send) usable locally and in CI.
- A documented, optional **self-hosted direct-delivery** path (Postfix relay) for people who don't want a SaaS sender.
- A **deliverability checklist** so self-hosters actually land in the inbox.

**Non-goals**
- A managed/hosted offering, autoscaling tuning, or multi-region.
- Reimplementing an MTA (outbound stays provider-adapter based; Postfix is an *optional* relay recipe, not a bundled component).
- Operator/CRD. A Helm chart is the right rung; a Kubernetes Operator is over-engineering for this.

## 2. Current state

- `docker/Dockerfile` — multi-stage build for all apps.
- `docker/docker-compose.yml` — api (8787), web (5173), worker, smtp-inbound (**2525**), postgres, valkey, rustfs (S3).
- `docker/docker-compose.test.yml` — adds mailpit for test mail capture.
- No `charts/`, no k8s manifests, no swaks/e2e mail script, no Postfix recipe.
- The port-25 problem: in compose, SMTP is mapped to 2525 for dev convenience. In production you need to receive on 25 (that's what other mail servers connect to). That's an L4/TCP concern.

---

## Phases

### Phase A — Helm chart (deploy to Kubernetes)

**Reasoning.** A Helm chart is the standard, boring way to ship a multi-service app to k8s. The only non-obvious part is SMTP: HTTP Ingress terminates HTTP(S), but inbound SMTP is a raw TCP protocol on port 25 → it needs a `Service type=LoadBalancer` (or NodePort) dedicated to the smtp-inbound pod. Everything else (api, web) is ordinary HTTP behind an Ingress.

**Tasks**
- `charts/myronai/` — a single umbrella chart:
  - Deployments: `api`, `worker`, `web`, `smtp-inbound`, `mcp-server` (optional, HTTP mode).
  - Postgres, Valkey, S3: **chart dependencies, not first-party.** Depend on Bitnami `postgresql` + `valkey` (and MinIO) as optional subcharts, with values to point at external managed services instead (the lazy + production-correct default: most people bring RDS/ElastiCache/S3).
  - `Service type=LoadBalancer` for `smtp-inbound` on port 25 (annotated for NLB/L4; `externalTrafficPolicy: Local` to preserve client IP — the verdict pipeline needs the real sender IP for SPF/DNSBL).
  - `Ingress` for `api` + `web` (+ `mcp-server`) with TLS.
  - `Secret` for `BETTER_AUTH_SECRET`, DB/redis URLs, provider keys (never in values.yaml; documented to use a real secret manager / `existingSecret`).
  - A migration `Job` (or initContainer) that runs `drizzle` migrate before api/worker start.
  - `values.yaml` with sane defaults + a `values-prod.yaml` example (external DB, cert-manager, real domain).
- `docs/deploy/kubernetes.md` — install walkthrough, the port-25/LoadBalancer explanation, DNS (MX → the SMTP LoadBalancer IP), and TLS.

**Definition of done**
- `helm install myronai charts/myronai -f my-values.yaml` brings up a working stack on a real cluster (kind for CI, one cloud cluster manually).
- Inbound SMTP is reachable on port 25 via the LoadBalancer and the **real client IP survives** to the verdict pipeline.
- Migrations run once, before app pods accept traffic.
- Secrets are never rendered from plaintext values; `existingSecret` path documented.

**Testing & validation**
- `helm lint` + `helm template` schema check in CI.
- `kind`-based CI job: install the chart (with in-cluster postgres/valkey/minio subcharts), wait for rollout, hit `/health` on api, and run the **Phase B e2e mail script** against the in-cluster SMTP Service. This is the real proof the chart works.
- Manual once: MX record → LoadBalancer IP, send a real external email, confirm receipt.

### Phase B — End-to-end mail-flow test harness

**Reasoning.** Unit + integration tests exercise the API; nothing proves an SMTP message travels the full path (receive → parse → thread → store → webhook/WS, and API/SDK send → provider). A tiny **swaks**-driven script closes that gap and doubles as the k8s smoke test.

**Tasks**
- `scripts/e2e-mailflow.sh` (bash + `swaks`, no new deps):
  1. **Inbound:** `swaks` sends a message to a known inbox address at the target SMTP host:port. Poll the API (`GET /v1/inboxes/:id/messages`) until it appears; assert subject/body/thread. Assert a webhook fired (point a webhook at a tiny catcher, or check `/deliveries`).
  2. **Outbound:** call `POST /v1/messages` (or SDK) with the `log` provider (dev) or mailpit (test stack); assert the message is captured by mailpit's API (`docker-compose.test.yml` already runs mailpit on 9553).
  3. **Verdict smoke (optional):** a GTUBE message → assert `spam` verdict (only when the spam profile is on — ties into [spam-protection.md](spam-protection.md)).
- Parameterize host/port/api-url so the same script runs against: local compose, the test stack, and an in-cluster Service (Phase A CI).
- Wire into CI as an optional job (needs the stack up).

**Definition of done**
- `./scripts/e2e-mailflow.sh --smtp localhost:2525 --api http://localhost:8787 --inbox <addr>` passes against local compose.
- The same script passes in the `kind` job against the chart.
- A regression in the receive path (e.g. the historical parse/thread bugs) fails this script.

**Testing & validation**
- The script *is* the test. Add a `--negative` mode: send to an unknown inbox → assert it's rejected/dropped, not stored.
- Run it against `docker-compose.test.yml` (mailpit) so outbound assertion needs no real provider.

### Phase C — Optional self-hosted direct delivery (Postfix relay recipe)

**Reasoning.** MyronAI outbound is a control plane over nine providers, **not** a direct MX-to-MX MTA — by design (deliverability is hard; reputation is a provider's job). But some self-hosters want zero third parties. The lazy, correct answer is *not* to build an MTA into the app — it's a **recipe** that puts Postfix in front of the existing `smtp-relay` provider. MyronAI already speaks SMTP relay; Postfix is just the relay target that does the actual MX delivery.

**Tasks**
- `docs/deploy/direct-delivery.md` — a documented recipe (not bundled code):
  - Run Postfix (containerized) as a null-client/relay; MyronAI's `smtp-relay` provider points at it.
  - Outbound DKIM signing at Postfix (OpenDKIM) or upstream — document which.
  - The hard truths, stated plainly: you need a clean IP with reverse DNS (PTR), SPF/DKIM/DMARC aligned, port 25 egress (many hosts block it), and warm-up. Link the Phase D checklist.
- Optional: a `docker-compose.direct.yml` **example overlay** (clearly labeled "advanced / bring-your-own-IP") wiring Postfix + OpenDKIM to the relay provider.

**Definition of done**
- Following the recipe, an outbound message is delivered directly to an external MX (test against a mailbox you control) and passes SPF+DKIM+DMARC at the receiver.
- The docs are unambiguous that this is advanced and that the managed providers remain the recommended default.

**Testing & validation**
- Manual, gated on real infra (a clean IP): send to a Gmail/Outlook test address, inspect headers for `dkim=pass spf=pass dmarc=pass`, confirm inbox (not spam) placement.
- Not in CI (requires a real deliverable IP) — documented as a manual acceptance step.

### Phase D — Deliverability / inbox-placement checklist

**Reasoning.** Self-hosting the send path means owning reputation. A concrete checklist prevents the #1 self-hoster failure ("my mail goes to spam"). Cheap to write, high value.

**Tasks**
- `docs/deliverability.md` (extend the existing file) — a checklist:
  - DNS: SPF, DKIM (selector + key), DMARC (start `p=none`, monitor, then tighten), PTR/reverse DNS, MX.
  - The `/v1/admin/domains/:id/zone-file` endpoint (already shipped) → paste-ready records.
  - Provider-specific notes (SES sandbox, dedicated IP warm-up, etc.).
  - A verification step: send to [mail-tester.com](https://www.mail-tester.com) or Google Postmaster Tools; aim for 10/10.
  - Link Phase C (direct delivery) and the spam plan (inbound verdicts).

**Definition of done**
- A new self-hoster can follow the checklist end-to-end and verify a passing SPF/DKIM/DMARC result before sending real mail.

**Testing & validation**
- Doc validation: run the listed verification tools against a configured domain, confirm the instructions produce a passing result.

---

## 3. Sequencing

Phase B (e2e script) first — it's small, immediately useful locally, and it's the smoke test Phase A depends on → Phase A (Helm, using B as its proof) → Phase D (checklist, pure docs) → Phase C (direct delivery, advanced/manual). The spam compose profile (Rspamd/ClamAV) is owned by [spam-protection.md](spam-protection.md) Phase 1–2 and only *referenced* by the e2e script's optional verdict smoke.

## 4. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Port 25 exposed to the internet on k8s | Dedicated L4 LoadBalancer Service, not Ingress; `externalTrafficPolicy: Local` to keep client IP; document firewalling/rate limits; auth still enforced for *submission* (587). |
| Client IP lost behind the LB (breaks SPF/DNSBL) | `externalTrafficPolicy: Local` (or proxy protocol); the e2e negative test should assert the verdict pipeline still sees a real IP. |
| Bundling Postgres/Redis/S3 in-chart for production | Default to *external* managed services; subcharts are opt-in for dev/kind only. |
| Direct delivery lands in spam | Phase D checklist is a hard prerequisite; docs steer to managed providers as the default. |
| CI can't get a deliverable IP | Phase C stays a manual acceptance step; CI covers A+B only. |

## 5. Open questions

- Chart layout: one umbrella chart (proposed) vs a chart-per-service? Umbrella is lazier and fine at this size.
- Do we vendor Bitnami subcharts or just document external DB/Redis/S3? (Lean: external by default, subcharts optional.)
- proxy-protocol vs `externalTrafficPolicy: Local` for client-IP preservation — pick based on the target LB (NLB supports both).
- Ship the `mcp-server` in the chart by default, or as an opt-in flag? (Default off; it's optional.)
