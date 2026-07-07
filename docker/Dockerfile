# Multi-stage build for MyronAI TS apps (api, smtp-inbound, worker, web, mcp-server).
# Each service picks its own entrypoint at runtime.
FROM node:20-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /app

# ── deps ────────────────────────────────────────────────────────────────────
FROM base AS deps
COPY package.json pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/db/package.json packages/db/
COPY packages/core/package.json packages/core/
COPY packages/queue/package.json packages/queue/
COPY packages/storage/package.json packages/storage/
COPY packages/sdk-ts/package.json packages/sdk-ts/
COPY apps/api/package.json apps/api/
COPY apps/smtp-inbound/package.json apps/smtp-inbound/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY apps/mcp-server/package.json apps/mcp-server/
COPY cli/package.json cli/
RUN pnpm install --frozen-lockfile

# ── build ──────────────────────────────────────────────────────────────────
FROM deps AS build
COPY . .
RUN pnpm build

# ── runtime (one image, service chosen via command) ─────────────────────────
FROM node:20-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
EXPOSE 8787
# Default to the API; docker-compose overrides per service.
CMD ["node", "apps/api/dist/index.js"]
