# Self-hosting

MyronAI is designed to run on your own infrastructure. This page covers the
architecture, the environment variables you must set, the backing services it
needs, how to run each process, and operational concerns (scaling, backups).

## Architecture

```
apps/
  api/            Hono REST + WebSocket server (the core control plane)
  smtp-inbound/   smtp-server daemon → parse → enqueue (inbound mail)
  worker/         BullMQ workers: ingest, outbound, webhooks, housekeeping
  web/            Vite/React/TanStack human UI (static build served by nginx)
  mcp-server/     MCP server exposing tools to AI agents (stdio)
packages/
  db/             Drizzle schema + migrations (Postgres, pgvector)
  contracts/      Zod schemas + RBAC scopes (shared source of truth)
  core/           mail/thread/event/dns/billing/embedding/list utilities
  config/         env validation + tsconfig presets
  queue/          Valkey + BullMQ wrappers (Redis-compatible)
  storage/        S3-compatible object store (local-fs fallback)
```

### Data flow

```
Inbound:  SMTP → smtp-inbound → object storage (raw EML) → Valkey queue
          → worker parses → SPF/DKIM verdict → threading → Postgres
          → webhook + WebSocket push

Outbound: SDK/MCP/CLI → POST /v1/inboxes/:id/messages → approval policy engine
          ├─ allow            → outbound worker → provider → webhook
          └─ require_approval → draft (pending) → human approves in UI
                                                → outbound worker → provider
```

The three long-running processes are **api**, **worker**, and **smtp-inbound**.
The web UI is a static bundle. The MCP server is invoked per-agent (usually on
the agent's machine, not the server).

## Required environment

Copy `.env.example` to `.env` and edit. The one variable you **must** set is the
auth secret; the rest have working defaults for local dev.

### `BETTER_AUTH_SECRET` — required, must be strong

better-auth signs sessions with this. Generate one:

```bash
openssl rand -base64 48
```

The config layer enforces this: in `NODE_ENV=production` the process **refuses
to start** if the secret is missing, still the placeholder
(`change-me-to-a-long-random-string`), or shorter than 32 characters. In
dev/test it warns once but continues. Never run production with the placeholder.

### Core

| Var | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | Set `production` in prod (enables the secret check + stricter behavior). |
| `API_PORT` | `9554` | Port the API listens on. The Docker stack maps this to `8787`. |
| `API_URL` | `http://localhost:9554` | Public base URL of the API; used in `/openapi.json`, onboard responses, etc. |
| `WEB_URL` | `http://localhost:9556` | Web origin; added to the CORS allow-list. `EXTRA_CORS_ORIGINS` (comma-separated) adds more. |
| `BETTER_AUTH_URL` | `http://localhost:8787` | Base URL better-auth issues cookies/redirects for. |

### Postgres (required)

MyronAI stores everything relational — orgs, inboxes, threads, messages,
drafts, approvals, webhooks, plans/usage, and **pgvector** embeddings — in
Postgres. Use an image/instance with the `vector` extension available
(`pgvector/pgvector:pg16` is used in the bundled stack).

| Var | Example |
|---|---|
| `DATABASE_URL` | `postgres://myronai:myronai@localhost:5432/myronai` |

Run migrations + seed once before first boot:

```bash
pnpm --filter @myronai/db migrate
pnpm --filter @myronai/db seed
```

### Valkey / Redis (required)

BullMQ queues (ingest, outbound, webhooks, housekeeping) and the WebSocket
pub/sub run on Valkey — a wire-compatible Redis fork. ioredis and BullMQ work
against it unchanged. Any Redis 6+/Valkey works.

| Var | Default |
|---|---|
| `REDIS_URL` | `redis://localhost:6379` |

### Object storage (required)

Raw `.eml` payloads and attachments go to an S3-compatible store. The bundled
stack uses RustFS (Apache-2.0, drop-in MinIO replacement); AWS S3, Cloudflare
R2, Backblaze B2, and MinIO all work — anything speaking the S3 API. The bucket
is auto-created on first write.

| Var | Default |
|---|---|
| `S3_ENDPOINT` | `http://localhost:9000` |
| `S3_REGION` | `us-east-1` |
| `S3_BUCKET` | `myronai` |
| `S3_ACCESS_KEY` / `S3_SECRET_KEY` | `minioadmin` / `minioadmin` |
| `S3_FORCE_PATH_STYLE` | `true` (required for MinIO/RustFS; can be `false` for AWS) |

### Inbound SMTP

| Var | Default | Notes |
|---|---|---|
| `SMTP_HOST` | `0.0.0.0` | Bind address for the inbound daemon. |
| `SMTP_PORT` | `9555` | Listen port (`2525` in the Docker stack; use `25` for real MX). |
| `SMTP_TLS_CERT_PATH` / `SMTP_TLS_KEY_PATH` | — | Set **both** (PEM paths) to advertise STARTTLS. |
| `SMTP_MAX_CONNECTIONS` | `50` | Max concurrent inbound connections. |
| `RSPAMD_URL` | — | Optional Rspamd spam scanner. Unset → spam scan is a no-op. |

The daemon also accepts **authenticated submission**: an inbox's email address
as the username and an API key as the password routes outbound through the API
send path, so approval policies and lists still apply.

### Domains & DKIM

| Var | Default | Notes |
|---|---|---|
| `DEFAULT_DOMAINS` | `mail.example.com` | Comma-separated domains seeded on first run. |
| `DKIM_ROTATION_GRACE_DAYS` | `14` | How long a rotated-out DKIM selector stays valid. |
| `SRS_SECRET` / `SRS_BOUNCER_DOMAIN` | — | Sender Rewriting Scheme for envelope-from rewriting of forwarded mail. |

### Optional integrations

| Var | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google social login (leave blank to disable). |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub social login. |
| `OPENAI_API_KEY`, `EMBEDDINGS_MODEL`, `EMBEDDINGS_BASE_URL` | Semantic (pgvector) search. Without a key, search gracefully falls back to Postgres FTS. |
| `ONBOARDING_ENABLED` | Set `false` to disable `POST /v1/onboard`. |
| `EXTRA_CORS_ORIGINS` | Comma-separated extra allowed web origins. |

Outbound provider credentials are documented in [providers](./providers.md).

## Running the services

### Docker (recommended)

```bash
cd docker && docker compose up -d
```

See [deploy/docker](./deploy/docker.md) for the full breakdown.

### From source

Requires Node + pnpm, with Postgres, Valkey, and object storage reachable.

```bash
pnpm install
pnpm --filter @myronai/db migrate
pnpm --filter @myronai/db seed
pnpm dev            # runs all apps in watch mode
```

To run processes individually (e.g. one per container/host):

```bash
node apps/api/dist/index.js
node apps/worker/dist/index.js
node apps/smtp-inbound/dist/index.js
```

(Build first with `pnpm build`.)

## Scaling notes

- **API** is stateless — run N replicas behind a load balancer. WebSocket
  events fan out through Valkey pub/sub, so any replica can serve any client.
- **Worker** processes BullMQ jobs; add replicas to increase throughput. Jobs
  are idempotent by `jobId` (the message id) where it matters, so duplicates are
  safe.
- **smtp-inbound** can be scaled horizontally behind the MX; each instance
  enqueues to the shared Valkey. Cap concurrency with `SMTP_MAX_CONNECTIONS`.
- **Postgres** is the single source of truth — scale it vertically and add read
  replicas if needed. pgvector search benefits from more RAM.
- **Valkey** should be persistent (`--appendonly yes`) so queued jobs survive a
  restart.

## Backups

- **Postgres** is the critical backup target — everything except raw payloads
  lives here. Take regular `pg_dump`/PITR snapshots.
- **Object storage** holds raw EML + attachments. Back up the bucket (or rely on
  your provider's durability/versioning). Losing it loses raw message bytes but
  not the parsed/threaded content in Postgres.
- **Valkey** holds transient queue state. Persistence protects in-flight jobs
  but it is not a system-of-record; a full loss is recoverable, just with some
  in-flight jobs dropped.
- **Secrets** — keep `BETTER_AUTH_SECRET`, provider keys, and DKIM private keys
  (stored per-domain in Postgres) safe. Rotating `BETTER_AUTH_SECRET`
  invalidates existing sessions.
