import { Hono } from "hono";
import { requireAuth } from "../lib/auth.js";

export const whoami = new Hono<{ Variables: { principal: import("../lib/auth.js").AuthPrincipal } }>();

whoami.get("/v1/whoami", requireAuth(), (c) => {
  const p = c.get("principal")!;
  return c.json({
    type: p.type,
    id: p.id,
    org_id: p.org_id,
    scopes: p.scopes,
    inbox_ids: p.inbox_ids,
    agent_id: p.agent_id ?? null,
    user_role: p.user_role ?? null,
    agent_roles: p.agent_roles ?? [],
  });
});
