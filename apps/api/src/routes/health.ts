import { Hono } from "hono";

export const health = new Hono();

health.get("/health", (c) => c.json({ status: "ok", service: "myronai-api", time: new Date().toISOString() }));
health.get("/v1/health", (c) => c.json({ status: "ok", service: "myronai-api", time: new Date().toISOString() }));
