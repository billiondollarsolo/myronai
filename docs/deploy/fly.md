# Deploy: Fly.io

Fly.io runs your containers close to users and — crucially for email — lets you
expose **raw TCP** services, so inbound SMTP on port 25 is straightforward. The
shape: a Fly app per MyronAI process (api, worker, smtp-inbound), Fly Postgres,
Fly Redis (Upstash), and an external S3-compatible bucket.

## Add-ons (data services)

- **Fly Postgres** — `fly postgres create`, then enable pgvector:
  `fly postgres connect -a <pg-app>` → `CREATE EXTENSION IF NOT EXISTS vector;`.
  Attach it to each app (`fly postgres attach`) to inject `DATABASE_URL`.
- **Redis** — `fly redis create` (Upstash-backed, Valkey/Redis-compatible);
  gives a `REDIS_URL`.
- **Object storage** — use Tigris (Fly's S3-compatible storage) or any external
  S3 (R2/B2/S3). Set the `S3_*` vars; R2/B2/Tigris want
  `S3_FORCE_PATH_STYLE=true` and a custom `S3_ENDPOINT`.

## Apps (one per process)

Each app builds from the repo `docker/Dockerfile` with its own `fly.toml`
setting the process command. Example `fly.toml` fragments:

**api** — HTTP + WebSocket:

```toml
app = "myronai-api"

[build]
  dockerfile = "docker/Dockerfile"

[processes]
  app = "node apps/api/dist/index.js"

[http_service]
  internal_port = 8787       # set API_PORT=8787
  force_https = true
  auto_stop_machines = false

[[http_service.checks]]
  path = "/health"
```

**worker** — no public service:

```toml
app = "myronai-worker"
[build]
  dockerfile = "docker/Dockerfile"
[processes]
  app = "node apps/worker/dist/index.js"
```

**smtp-inbound** — raw TCP for real MX:

```toml
app = "myronai-smtp"
[build]
  dockerfile = "docker/Dockerfile"
[processes]
  app = "node apps/smtp-inbound/dist/index.js"

[[services]]
  internal_port = 25          # set SMTP_PORT=25, SMTP_HOST=0.0.0.0
  protocol = "tcp"
  [[services.ports]]
    port = 25                 # public port 25 → your MX
```

The web UI (`apps/web/dist`) can be a fourth app (nginx image serving the static
build) or hosted on any static host.

## Migrations

Run once against Fly Postgres, e.g. `fly ssh console -a myronai-api -C "sh -lc 'pnpm --filter @myronai/db migrate && pnpm --filter @myronai/db seed'"`,
or a `[deploy] release_command` in the api `fly.toml`.

## Secrets & env

```bash
fly secrets set -a myronai-api \
  BETTER_AUTH_SECRET="$(openssl rand -base64 48)" \
  API_URL=https://myronai-api.fly.dev \
  BETTER_AUTH_URL=https://myronai-api.fly.dev \
  WEB_URL=https://myronai-web.fly.dev \
  API_PORT=8787 \
  S3_ENDPOINT=https://fly.storage.tigris.dev S3_BUCKET=myronai \
  S3_ACCESS_KEY=… S3_SECRET_KEY=… S3_FORCE_PATH_STYLE=true \
  DEFAULT_OUTBOUND_PROVIDER=resend RESEND_API_KEY=… \
  DEFAULT_DOMAINS=mail.example.com
```

Set the shared data vars (`BETTER_AUTH_SECRET`, `S3_*`, provider creds) on the
`worker` and `smtp` apps too; `DATABASE_URL`/`REDIS_URL` come from
attach/create. `NODE_ENV=production` is baked into the runtime image.

## Exposing the API and inbound SMTP

- **API + WS**: the `http_service` gives you `https://myronai-api.fly.dev` with
  TLS and WebSocket support. Point `API_URL`/`BETTER_AUTH_URL` at it.
- **Inbound SMTP**: the raw `tcp` service on **port 25** is Fly's advantage —
  point your domain's **MX** record at the smtp app (`myronai-smtp.fly.dev` or a
  dedicated IPv4 via `fly ips allocate-v4`). Add `SMTP_TLS_CERT_PATH`/
  `SMTP_TLS_KEY_PATH` to advertise STARTTLS.

## Notes

- Give the smtp app a **dedicated IPv4** so its PTR/reputation is stable and
  MX resolution is clean.
- Scale the worker with `fly scale count -a myronai-worker 3`; the API is
  stateless and can scale the same way behind Fly's proxy.
