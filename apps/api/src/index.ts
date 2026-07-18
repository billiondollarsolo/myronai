import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { bodyLimit } from "hono/body-limit";
import { serve } from "@hono/node-server";
import { env } from "@myronai/config";
import { authMiddleware } from "./lib/auth.js";
import { errorHandler } from "./lib/errors.js";
import { health } from "./routes/health.js";
import { whoami } from "./routes/whoami.js";
import { inboxes } from "./routes/inboxes.js";
import { messages } from "./routes/messages.js";
import { approvals } from "./routes/approvals.js";
import { keys } from "./routes/keys.js";
import { webhooks } from "./routes/webhooks.js";
import { agents } from "./routes/agents.js";
import { admin } from "./routes/admin.js";
import { ingest } from "./routes/ingest.js";
import { inbound } from "./routes/inbound.js";
import { users } from "./routes/users.js";
import { groups } from "./routes/groups.js";
import { labels } from "./routes/labels.js";
import { onboard } from "./routes/onboard.js";
import { feedback } from "./routes/feedback.js";
import { lists } from "./routes/lists.js";
import { metrics } from "./routes/metrics.js";
import { pods } from "./routes/pods.js";
import { authRoutes } from "./routes/auth.js";
import type { AuthPrincipal } from "./lib/auth.js";
import { attachWebSocket } from "./lib/ws.js";

type Vars = { principal: AuthPrincipal | undefined };

const app = new Hono<{ Variables: Vars }>();

// ── global middleware ─────────────────────────────────────────────────────
app.use("*", logger());

// CORS: allow the configured web origins (comma-separated WEB_URL, plus the
// dev ports). Preflight (OPTIONS) returns 204. Credentials included so the
// better-auth session cookie is sent cross-origin.
const allowedOrigins = [
  env().WEB_URL,
  "http://localhost:5173",
  "http://localhost:5174",
  "http://localhost:9556",
  ...(process.env.EXTRA_CORS_ORIGINS?.split(",").map((s) => s.trim()) ?? []),
].filter(Boolean) as string[];

app.use(
  "*",
  cors({
    origin: (origin: string) => (origin && allowedOrigins.includes(origin) ? origin : null),
    credentials: true,
    allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Internal-Token"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    exposeHeaders: ["Set-Cookie", "Retry-After"],
    maxAge: 86400,
  }),
);
// Hard request body size limit (30 MB) on the API surface — prevents multi-GB JSON buffering DoS.
app.use(
  "/v1/*",
  bodyLimit({
    maxSize: 30 * 1024 * 1024,
    onError: (c) => c.json({ error: { code: "payload_too_large", message: "Request body exceeds 30MB limit" } }, 413),
  }),
);
app.onError(errorHandler);
app.notFound((c) => c.json({ error: { code: "not_found", message: "Not found" } }, 404));

// Auth resolution (does not require auth — routes gate themselves).
// better-auth owns /api/auth/* — no middleware there.
app.use("/v1/*", authMiddleware);
app.use("/internal/*", authMiddleware);

// ── routes ────────────────────────────────────────────────────────────────
app.route("/", health);
app.route("/", authRoutes); // /api/auth/* + /api/session
app.route("/", whoami);
app.route("/", inboxes);
app.route("/", messages);
app.route("/", approvals);
app.route("/", keys);
app.route("/", webhooks);
app.route("/", agents);
app.route("/", groups);
app.route("/", labels);
app.route("/", onboard);
app.route("/", users);
app.route("/", admin);
app.route("/", ingest);
app.route("/", inbound);
app.route("/", feedback);
app.route("/", lists);
app.route("/", metrics);
app.route("/", pods);

// ── machine-readable API descriptors (agent-native DX) ─────────────────────
// Auto-derived from the registered route table so they never drift from code.
function routeTable(): { method: string; path: string }[] {
  const seen = new Set<string>();
  const out: { method: string; path: string }[] = [];
  for (const r of app.routes) {
    if (r.method === "ALL") continue;
    const key = `${r.method} ${r.path}`;
    if (seen.has(key) || !r.path.startsWith("/v1")) continue;
    seen.add(key);
    out.push({ method: r.method, path: r.path });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

app.get("/openapi.json", (c) => {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { method, path } of routeTable()) {
    // Hono ':param' → OpenAPI '{param}'.
    const oaPath = path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
    paths[oaPath] ??= {};
    paths[oaPath][method.toLowerCase()] = {
      operationId: `${method.toLowerCase()}${oaPath.replace(/[^A-Za-z0-9]/g, "_")}`,
      security: [{ bearerAuth: [] }],
      responses: { "200": { description: "OK" } },
    };
  }
  return c.json({
    openapi: "3.1.0",
    info: { title: "MyronAI API", version: "0.1.0", description: "Agent-native email API." },
    servers: [{ url: env().API_URL }],
    components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } } },
    paths,
  });
});

app.get("/llms.txt", (c) => {
  const lines = [
    "# MyronAI — agent-native email API",
    "",
    "Base URL: " + env().API_URL,
    "Auth: Authorization: Bearer <myronai_live_…>",
    "Full machine spec: /openapi.json",
    "",
    "## Endpoints",
    ...routeTable().map((r) => `${r.method} ${r.path}`),
  ];
  return c.text(lines.join("\n") + "\n");
});

// ── start ──────────────────────────────────────────────────────────────────
const port = env().API_PORT;
const server = serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, (info: { port: number }) => {
  console.log(`▲ MyronAI API listening on http://0.0.0.0:${info.port}`);
});

// Attach WebSocket stream (server is @hono/node-server's ServerType, which wraps node http.Server)
attachWebSocket(server as unknown as import("node:http").Server);

// Graceful shutdown
const shutdown = (signal: string) => {
  console.log(`\n${signal} received, shutting down…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

export { app };
