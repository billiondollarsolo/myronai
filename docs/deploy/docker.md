# Deploy: Docker Compose

The bundled `docker/docker-compose.yml` brings up the entire stack — Postgres
(pgvector), Valkey, object storage, and the MyronAI services — on one host. This
is the fastest path to a working deployment and the reference for the others.

## What comes up

| Service | Image / entrypoint | Published port |
|---|---|---|
| `postgres` | `pgvector/pgvector:pg16` | `5432` |
| `redis` (Valkey) | `valkey/valkey:8-alpine` (`--appendonly yes`) | `6379` |
| `rustfs` | `rustfs/rustfs:latest` (S3-compatible) | `9000` (S3), `9001` (console) |
| `migrate` | one-shot: `@myronai/db migrate` + `seed` | — |
| `api` | `node apps/api/dist/index.js` | `8787` |
| `worker` | `node apps/worker/dist/index.js` | — |
| `smtp` | `node apps/smtp-inbound/dist/index.js` | `2525` |
| `web` | `nginx:alpine` serving the built UI | `5173` |

All MyronAI services build from a single multi-stage `docker/Dockerfile` and
pick their entrypoint via the compose `command`. `migrate` runs migrations +
seed once and the `api`/`worker` wait for it to complete successfully.

## Steps

```bash
# 1. Configure
cp .env.example .env

# 2. Set a strong auth secret (the images run NODE_ENV=production, which
#    REFUSES to start with the placeholder secret).
openssl rand -base64 48    # → put in .env as BETTER_AUTH_SECRET

# 3. Boot
cd docker && docker compose up -d

# 4. Verify
curl http://localhost:8787/health
open http://localhost:5173
```

The compose services load env via `env_file: ../.env`, so everything is driven
by your `.env`.

## Important env for a real deployment

- `BETTER_AUTH_SECRET` — required, strong (`openssl rand -base64 48`).
- `NODE_ENV=production` — the runtime image already sets this.
- `API_URL` / `BETTER_AUTH_URL` / `WEB_URL` — set to your public URLs so
  cookies, CORS, and `/openapi.json` are correct. Add extra web origins with
  `EXTRA_CORS_ORIGINS`.
- `DEFAULT_OUTBOUND_PROVIDER` + provider creds — see [providers](./providers.md).
  Leave as `log` to run without sending real mail.
- `DEFAULT_DOMAINS` — the domain(s) seeded on first run.

## Exposing the API and inbound SMTP

- **API + WebSocket**: put a TLS-terminating reverse proxy (nginx/Caddy/Traefik)
  in front of `api:8787`. WebSockets (`/v1/stream`) need upgrade headers passed
  through. Point `API_URL`/`BETTER_AUTH_URL` at the public HTTPS URL.
- **Web UI**: serve `web:5173` behind the same proxy (or a separate hostname).
- **Inbound SMTP**: the `smtp` service publishes `2525`. Real mail servers
  connect on port **25**, so either map the host's `25` to the container
  (`ports: ["25:2525"]` — needs privilege) or run the daemon with `SMTP_PORT=25`.
  Point your domain's **MX** record at this host. To receive on port 25 you
  usually need a provider/network that doesn't block inbound 25.
- **STARTTLS** on inbound: set `SMTP_TLS_CERT_PATH` and `SMTP_TLS_KEY_PATH`
  (both) to PEM paths mounted into the container.

## Persistence & backups

The compose file uses named volumes: `pgdata`, `valkey-data`, `rustfs-data`.
Back up Postgres (system of record) and the object store (raw EML +
attachments); see [self-hosting → backups](../self-hosting.md#backups). Keep
Valkey's `--appendonly` on so queued jobs survive restarts.

## Scaling on one host

Add worker/smtp replicas:

```bash
docker compose up -d --scale worker=3 --scale smtp=2
```

The API is stateless behind a proxy; jobs and WebSocket fan-out coordinate
through Valkey. For multi-host, move Postgres/Valkey/object-store to managed
services and run the app containers on your orchestrator — the platform recipes
([Railway](./railway.md), [Render](./render.md), [Fly](./fly.md)) show that
shape.
