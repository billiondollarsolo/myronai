import { Hono } from "hono";
import { auth } from "../lib/auth-config.js";

/**
 * Auth routes. better-auth mounts its entire handler (signup, signin, signout,
 * two-factor/*, callback/* for OAuth) under /api/auth/*. The WebUI's auth
 * client calls these endpoints directly.
 *
 * We mount at /api/auth so better-auth's expected paths align, and the global
 * authMiddleware in index.ts skips this prefix.
 */
export const authRoutes = new Hono();

authRoutes.all("/api/auth/*", (c) => auth.handler(c.req.raw));

// Convenience: get the current session (also resolvable via middleware, but
// this is the canonical better-auth endpoint the WebUI uses).
authRoutes.get("/api/session", (c) => auth.handler(c.req.raw));

export { auth };
