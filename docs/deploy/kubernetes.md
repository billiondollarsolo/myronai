# Deploy: Kubernetes (Helm)

The MyronAI Helm chart (`charts/myronai`) is an umbrella that deploys every
process — **api**, **web**, **worker**, inbound **smtp**, and the optional
**mcp** server — plus a pre-install migrations Job. Datastores default to
**external** managed services; in-cluster subcharts are opt-in for dev/kind.

The one thing that makes email different from a normal web app: inbound SMTP
needs a **raw L4 LoadBalancer on port 25** (not Ingress), and your domain's
**MX** record has to point at that LoadBalancer's address. That story is
[below](#inbound-smtp-port-25).

## Prerequisites

- A Kubernetes cluster and `kubectl` + `helm` 3.8+ (OCI subchart support).
- **Datastores** — one of:
  - **External (default, recommended for prod):** a Postgres with the
    **pgvector** extension (`CREATE EXTENSION vector;`), a Redis/Valkey, and an
    S3-compatible bucket. Keep `externalDatabase.enabled`,
    `externalRedis.enabled`, `externalS3.enabled` all `true`.
  - **Bundled subcharts (dev/kind):** flip on `postgresql.enabled`,
    `valkey.enabled`, `minio.enabled` and the chart wires the in-cluster URLs
    for you (via the `commonEnv` helper). These are **off by default** — don't
    run them in production.
- A `LoadBalancer` provider that can expose **TCP port 25** — a cloud LB (AWS
  NLB, GKE L4) or MetalLB on bare metal. If you have none, use the NodePort
  fallback.
- **cert-manager** (optional) if you want automatic TLS for the api/web Ingress.

## 1. Secrets first

Credentials live in a Kubernetes Secret whose **keys are the app env var
names** (`BETTER_AUTH_SECRET`, `DATABASE_URL`, …). The recommended path is an
**externally-managed** Secret referenced by `secrets.existingSecret` — when that
is set, the chart renders **no** Secret of its own and just `envFrom`-references
yours.

```bash
# BETTER_AUTH_SECRET must be a real, high-entropy value (>=32 chars in prod).
cat > prod.env <<EOF
BETTER_AUTH_SECRET=$(openssl rand -base64 48)
DATABASE_URL=postgresql://user:pass@db.internal:5432/myronai?sslmode=require
# REDIS_URL only here if it embeds credentials; otherwise set config.redisUrl
S3_ACCESS_KEY=AKIA...
S3_SECRET_KEY=...
OPENAI_API_KEY=sk-...
# provider keys as needed: RESEND_API_KEY / SES_* / POSTMARK_API_KEY / ...
# SRS_SECRET=... (bounce/forward rewriting)
EOF

kubectl create secret generic myronai-secrets --from-env-file=prod.env
rm prod.env
```

Then point the chart at it:

```yaml
secrets:
  existingSecret: myronai-secrets
```

> **Prod hardening.** When `config.nodeEnv: production`, the chart **refuses to
> install** if `BETTER_AUTH_SECRET` is missing, shorter than 32 chars, or looks
> like a placeholder (e.g. `changeme` / `secret`). This fails at
> `helm install`/template time — before any pod starts — so a placeholder can
> never reach a running cluster. Generate a real one (`openssl rand -base64 48`)
> up front.

If you'd rather let the chart create the Secret, leave `existingSecret` empty
and set the inline `secrets.*` keys in your values file instead
(`secrets.betterAuthSecret`, `secrets.databaseUrl`, …). Empty optional values
are omitted from the rendered Secret. `existingSecret` takes precedence when
both are present.

## 2. A values file

Start from `charts/myronai/values-prod.yaml` (external RDS/ElastiCache/S3,
cert-manager TLS, AWS NLB for SMTP) and adjust. A minimal external-datastore
`my-values.yaml`:

```yaml
image:
  repository: ghcr.io/alphabravo/myronai
  tag: "0.1.0"

# External datastores (default). Connection STRINGS are secret/config, not here.
externalDatabase: { enabled: true }
externalRedis:    { enabled: true }
externalS3:       { enabled: true }
postgresql: { enabled: false }
valkey:     { enabled: false }
minio:      { enabled: false }

config:
  nodeEnv: production
  apiUrl:         "https://app.myron.example.com"
  webUrl:         "https://app.myron.example.com"
  betterAuthUrl:  "https://app.myron.example.com"
  redisUrl:       "rediss://myronai.abc123.use1.cache.amazonaws.com:6379"
  s3:
    endpoint:       "https://s3.us-east-1.amazonaws.com"
    region:         "us-east-1"
    bucket:         "myronai-prod-mail"
    forcePathStyle: false           # true for R2/B2/MinIO
  defaultOutboundProvider: "ses"    # resend|ses|postmark|mailgun|sendgrid|brevo|smtp|cloudflare|log
  defaultDomains:          "mail.myron.example.com"

secrets:
  existingSecret: myronai-secrets
```

> The app ports are **pinned**: `config.apiPort: 8787` (== `api.containerPort`)
> and `config.smtpPort: 25` (== `smtp.containerPort`). Don't change one without
> the other. `NODE_ENV=production` also gates the secret hardening above.

## 3. Install

```bash
# If using bundled subcharts, pull dependencies first:
# helm dependency update charts/myronai

helm install myronai charts/myronai -f my-values.yaml
```

The `migrations` Job runs as a **pre-install / pre-upgrade** Helm hook
(`hookWeight: -5`, `restartPolicy: Never`, `backoffLimit: 3`) and executes
drizzle migrate + seed against `DATABASE_URL` **before** the app pods roll.
Watch it and the rollout:

```bash
kubectl get jobs -l app.kubernetes.io/instance=myronai
kubectl rollout status deploy/myronai-api
kubectl get svc -l app.kubernetes.io/instance=myronai
```

## Inbound SMTP (port 25)

### Why an L4 LoadBalancer, not Ingress

Ingress is an **HTTP(S) / L7** router — it terminates TLS and speaks HTTP. Real
inbound email is a plaintext-then-STARTTLS **TCP** conversation on **port 25**,
so it can't ride the Ingress. The chart therefore ships a **dedicated L4
Service**, `smtpService`, separate from the HTTP Ingress:

```yaml
smtpService:
  type: LoadBalancer          # or NodePort on bare metal with no LB
  port: 25
  externalTrafficPolicy: Local
  target: aws                 # aws | gke | metallb | none  -> picks the annotation block
```

### `externalTrafficPolicy: Local` — preserve the client IP

Set it to `Local`. The default (`Cluster`) SNATs the packet as it hops between
nodes, so the sending MTA's real IP is lost — which breaks **SPF** checks and
**DNSBL** lookups, the core of spam filtering. `Local` delivers straight to a
node running the smtp pod and keeps the source IP intact. (Trade-off: only nodes
running an smtp pod pass the LB health check, so make sure the smtp Deployment is
scheduled where the LB can reach it.)

### Per-target annotations

`smtpService.target` selects which annotation block the chart merges onto the
Service. `smtpService.extraAnnotations` is **always** merged (an escape hatch).

**AWS — Network Load Balancer** (`target: aws`) merges:

```yaml
service.beta.kubernetes.io/aws-load-balancer-type: external
service.beta.kubernetes.io/aws-load-balancer-nlb-target-type: instance
service.beta.kubernetes.io/aws-load-balancer-scheme: internet-facing
```

An NLB is L4 and forwards raw TCP/25 — exactly what SMTP needs.

**GKE — L4 RBS** (`target: gke`) merges:

```yaml
cloud.google.com/l4-rbs: enabled
```

**MetalLB — bare metal** (`target: metallb`) merges:

```yaml
metallb.universe.tf/address-pool: default
```

Pin a stable address with `smtpService.loadBalancerIP` (from your MetalLB pool),
and optionally lock down who can reach port 25 with
`smtpService.loadBalancerSourceRanges`.

### NodePort fallback (no LoadBalancer)

If the cluster has no LB integration, expose SMTP on a node port and route
:25 to it externally (edge firewall/DNAT):

```yaml
smtpService:
  type: NodePort
  nodePort: 30025            # your MX ultimately resolves to a public IP -> :30025
  externalTrafficPolicy: Local
```

### Point your MX record at it

Get the LoadBalancer's external address, then create the MX record for the mail
domain (`config.defaultDomains`) pointing a hostname at that address:

```bash
kubectl get svc myronai-smtp -o wide
# EXTERNAL-IP:  a1b2c3...elb.amazonaws.com   (or an IP)
```

```dns
; A/AAAA (or CNAME) for the mail host, then MX at it
mail.myron.example.com.   IN  A    <smtp-loadbalancer-ip>
myron.example.com.        IN  MX   10 mail.myron.example.com.
```

Cloud LBs often give a **hostname**, not an IP — MX must reference a hostname
with A/AAAA records (not a CNAME), so publish an A/AAAA record for `mail.…` and
point MX at that name. For reputation, give the LB a stable IP and set up a
matching **PTR** (reverse DNS) with your provider.

### SMTP STARTTLS (optional)

To advertise STARTTLS on inbound, mount a cert and enable it — this sets
`SMTP_TLS_CERT_PATH` / `SMTP_TLS_KEY_PATH`:

```yaml
smtp:
  tls:
    enabled: true
    existingSecret: myronai-smtp-tls   # a kubernetes.io/tls Secret
    mountPath: /etc/myronai/smtp-tls
```

## TLS + Ingress for api and web

The api and web run behind a single **HTTP Ingress**. With cert-manager, add its
issuer annotation and the chart handles the routing and TLS Secret:

```yaml
ingress:
  enabled: true
  className: nginx
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
  host: app.myron.example.com
  paths:
    web:      { enabled: true, path: /,         pathType: Prefix }  # -> web svc
    api:      { enabled: true, path: /v1,       pathType: Prefix }  # -> api svc
    internal: { enabled: true, path: /internal, pathType: Prefix }  # -> api svc
    mcp:      { enabled: false, path: /mcp,     pathType: Prefix }  # if mcp.enabled
  tls:
    enabled: true
    secretName: myronai-tls
    hosts: []            # empty -> [ingress.host]
```

Set `config.apiUrl` / `config.webUrl` / `config.betterAuthUrl` to the public
Ingress host (all three usually the same origin). Point a DNS A/CNAME for
`app.myron.example.com` at your Ingress controller's address. Without
cert-manager, pre-create the `myronai-tls` Secret yourself (or terminate TLS at
the LB and drop the cert-manager annotation).

The web tier serves the SPA via nginx and proxies `/v1` + `/internal` to the api
Service; that upstream is wired automatically (`${API_UPSTREAM}` in
`web.nginxConfig`), so you rarely touch it.

## Enabling the antispam scanners

Inbound mail can be scanned by **rspamd** and/or **ClamAV**. They run as your own
external services; the chart just points the workers at them.
`config.spamScanners` is a comma-separated, **ordered** list — empty means
scanning is off.

```yaml
config:
  spamScanners: "rspamd,clamav"   # ordered; run rspamd first, then clamav
  rspamdUrl:  "http://rspamd.antispam.svc:11333"
  clamavHost: "clamav.antispam.svc"
  clamavPort: "3310"
```

Set only the ones you list. To turn scanning off, leave `spamScanners: ""`. The
client IP preserved by `externalTrafficPolicy: Local` (above) is what makes the
DNSBL/SPF checks in rspamd meaningful.

## Common operations

```bash
# Upgrade (re-runs the pre-upgrade migrations hook):
helm upgrade myronai charts/myronai -f my-values.yaml

# Scale (or set api.autoscaling.enabled: true for an HPA):
kubectl scale deploy/myronai-worker --replicas=3

# Roll back:
helm rollback myronai

# Uninstall (external datastores are NOT touched):
helm uninstall myronai
```

## Notes

- **api** is stateless (HTTP + WS, `/health` probes) and scales freely;
  **worker** has no HTTP endpoint or probe; **smtp** uses a TCP-socket probe.
- Give the SMTP LoadBalancer a **dedicated, stable IP** with matching PTR — MX
  resolution and sender reputation both depend on it.
- Bundled subcharts (`postgresql` / `valkey` / `minio`) are for dev/kind only;
  in production keep the `external*` flags on and supply real connection
  strings via the Secret/ConfigMap.
