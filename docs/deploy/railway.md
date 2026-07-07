# Deploy: Railway

Railway gives you managed Postgres + Redis and Docker-image services with public
domains. MyronAI maps cleanly: managed data services + three app services (api,
worker, smtp-inbound) built from the one repo Dockerfile, plus the static web
UI.

## Add-ons (data services)

Provision these from the Railway dashboard (**New → Database**):

- **PostgreSQL** — needs pgvector. Enable the `vector` extension
  (`CREATE EXTENSION IF NOT EXISTS vector;`) after provisioning. Railway exposes
  `DATABASE_URL`.
- **Redis** — Railway's Redis works as Valkey's wire-compatible equivalent;
  exposes `REDIS_URL`.
- **Object storage** — Railway has no first-party S3. Use an external
  S3-compatible bucket (Cloudflare R2, Backblaze B2, or AWS S3) and set the
  `S3_*` vars. R2/B2 want `S3_FORCE_PATH_STYLE=true` and a custom `S3_ENDPOINT`.

## App services

Create three services from the same repo, each using `docker/Dockerfile` but a
different start command (Railway lets you override the container command / start
command):

| Service | Command | Public? |
|---|---|---|
| `api` | `node apps/api/dist/index.js` | yes (HTTP + WS) |
| `worker` | `node apps/worker/dist/index.js` | no |
| `smtp-inbound` | `node apps/smtp-inbound/dist/index.js` | TCP (see below) |

Run migrations once — either a one-off `migrate` service
(`sh -c "pnpm --filter @myronai/db migrate && pnpm --filter @myronai/db seed"`)
or a deploy/release step before the API starts.

## Environment

Set on each app service (Railway supports shared variables / references):

```bash
NODE_ENV=production
BETTER_AUTH_SECRET=<openssl rand -base64 48>   # required; prod refuses placeholder
DATABASE_URL=${{Postgres.DATABASE_URL}}
REDIS_URL=${{Redis.REDIS_URL}}

# Public URLs — use your Railway domains
API_URL=https://api-yourapp.up.railway.app
BETTER_AUTH_URL=https://api-yourapp.up.railway.app
WEB_URL=https://app-yourapp.up.railway.app

# Object storage (external S3-compatible)
S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
S3_BUCKET=myronai
S3_ACCESS_KEY=…
S3_SECRET_KEY=…
S3_FORCE_PATH_STYLE=true

# Outbound provider (see providers.md) — or leave log for now
DEFAULT_OUTBOUND_PROVIDER=resend
RESEND_API_KEY=…
DEFAULT_DOMAINS=mail.example.com
```

## Exposing the API

Railway gives the `api` service an HTTPS domain and terminates TLS. WebSockets
(`/v1/stream`) work over the same domain. Set `API_URL`/`BETTER_AUTH_URL` to it,
and `WEB_URL` to wherever you host the UI (a static host or an nginx service
serving `apps/web/dist`). Add the web origin to CORS via `WEB_URL` /
`EXTRA_CORS_ORIGINS`.

## Exposing inbound SMTP

The `smtp-inbound` service listens on TCP, not HTTP. Enable **TCP proxy** on the
service (Railway → service → Settings → TCP Proxy), which maps a public host:port
to the container's `SMTP_PORT`. Because you can't always get port 25 directly,
either:

- point your domain's **MX** at the TCP-proxy host and accept that some senders
  won't reach a non-25 port, or
- put a small relay in front that forwards 25 → the Railway TCP endpoint, or
- use a provider's inbound routing (e.g. Cloudflare Email Routing) that forwards
  to the SMTP endpoint.

Set `SMTP_HOST=0.0.0.0` and a `SMTP_PORT` matching the TCP proxy target.

## Notes

- Keep the three app services on the same project so they share the
  `DATABASE_URL`/`REDIS_URL` references.
- Scale `worker` horizontally for throughput; `api` is stateless behind
  Railway's proxy.
