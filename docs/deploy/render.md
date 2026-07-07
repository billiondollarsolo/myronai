# Deploy: Render

Render offers managed Postgres and Key Value (Redis-compatible), web services,
private services, and background workers. MyronAI maps to: a public **web
service** for the API, private/background services for the worker and SMTP
daemon, and a static site (or web service) for the UI.

## Add-ons (data services)

- **Render PostgreSQL** — provision it, then enable pgvector
  (`CREATE EXTENSION IF NOT EXISTS vector;`). Use the **internal**
  connection string for `DATABASE_URL`.
- **Render Key Value** (Redis-compatible) — use its internal URL for
  `REDIS_URL`. Valkey/BullMQ speak the same protocol.
- **Object storage** — Render has no S3 product; use an external S3-compatible
  bucket (Cloudflare R2, Backblaze B2, or AWS S3) and set the `S3_*` vars.

## Services

Build all from the repo `docker/Dockerfile` (set the Docker context to the repo
root), overriding the start command per service:

| Render service type | Name | Start command | Exposed |
|---|---|---|---|
| Web Service | `api` | `node apps/api/dist/index.js` | HTTPS + WS |
| Background Worker | `worker` | `node apps/worker/dist/index.js` | no |
| Private Service | `smtp-inbound` | `node apps/smtp-inbound/dist/index.js` | TCP (internal) |
| Static Site *or* Web Service | `web` | serve `apps/web/dist` | HTTPS |

Run migrations + seed once with a **Job** (or a pre-deploy command on the API):
`sh -c "pnpm --filter @myronai/db migrate && pnpm --filter @myronai/db seed"`.

## Environment

Set these as service env vars (or a shared Env Group):

```bash
NODE_ENV=production
BETTER_AUTH_SECRET=<openssl rand -base64 48>
DATABASE_URL=<render postgres internal url>
REDIS_URL=<render key value internal url>

API_URL=https://myronai-api.onrender.com
BETTER_AUTH_URL=https://myronai-api.onrender.com
WEB_URL=https://myronai-web.onrender.com

S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
S3_BUCKET=myronai
S3_ACCESS_KEY=…
S3_SECRET_KEY=…
S3_FORCE_PATH_STYLE=true

DEFAULT_OUTBOUND_PROVIDER=resend
RESEND_API_KEY=…
DEFAULT_DOMAINS=mail.example.com
```

`PORT`: Render sets a `PORT` env for web services. Set `API_PORT` to that value
(or bind the API to it) so Render's health checks and routing hit the right
port; internally the app reads `API_PORT`.

## Exposing the API

The `api` web service gets a public HTTPS URL with TLS terminated by Render;
WebSockets are supported. Point `API_URL`/`BETTER_AUTH_URL` at it and set
`WEB_URL` to the UI's URL so CORS + cookies line up.

## Exposing inbound SMTP

Render **web/private services are HTTP(S)-oriented** and don't expose arbitrary
public TCP ports the way a raw VM does. For inbound SMTP you have two realistic
options:

1. **Provider inbound routing** — use Cloudflare Email Routing (or a provider's
   inbound parse/forward) and forward mail to the SMTP daemon, reached as a
   private service from a small public relay you control, **or**
2. **Run smtp-inbound elsewhere** — a small VM/host with port 25 open that
   enqueues to the same Render Key Value + writes to the same object store and
   Postgres. The daemon only needs `DATABASE_URL`, `REDIS_URL`, and `S3_*`.

If you only need agents to **send** (and receive via a provider's routing), you
can skip a publicly-reachable SMTP daemon entirely.

## Notes

- Keep all services in one Render project/region so internal URLs and low
  latency to Postgres/Key Value hold.
- Scale the `worker` service's instance count for throughput.
