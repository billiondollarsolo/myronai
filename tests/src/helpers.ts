/**
 * Test bootstrap. Waits for the API to be reachable at API_URL (default
 * http://localhost:8787), then creates a test inbox using a pre-provisioned
 * admin API key (MYRONAI_TEST_API_KEY env) or creates one directly in the DB.
 *
 * Run after the stack is up. For docker-compose.test.yml + host-run services:
 *   DATABASE_URL=... REDIS_URL=... pnpm test:integration
 */

export const API_URL = process.env.API_URL ?? "http://localhost:9554";
export const SMTP_HOST = process.env.SMTP_HOST ?? "127.0.0.1";
export const SMTP_PORT = Number(process.env.SMTP_PORT ?? "9555");

/** Wait for the API health endpoint, up to `timeoutMs`. */
export async function waitForApi(timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${API_URL}/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API not reachable at ${API_URL} after ${timeoutMs}ms`);
}

/** A test context with an authenticated admin API key + a test inbox. */
export interface TestContext {
  apiKey: string;
  inboxId: string;
  inboxEmail: string;
  cleanup: () => Promise<void>;
}

/**
 * Set up a test context. Uses MYRONAI_TEST_API_KEY if provided; otherwise
 * provisions an admin key directly in the DB via the migrate/seed connection.
 * Then creates a fresh test inbox.
 */
export async function setupTestContext(): Promise<TestContext> {
  let apiKey = process.env.MYRONAI_TEST_API_KEY;

  if (!apiKey) {
    // Provision a key directly in Postgres (requires DATABASE_URL).
    apiKey = await provisionApiKey();
  }

  // Create a test inbox via the API
  const inboxRes = await fetch(`${API_URL}/v1/inboxes`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ display_name: "Test Inbox" }),
  });
  if (!inboxRes.ok) {
    throw new Error(`inbox creation failed: ${inboxRes.status} ${await inboxRes.text()}`);
  }
  const inbox = (await inboxRes.json()) as { id: string; email_address: string };

  return {
    apiKey,
    inboxId: inbox.id,
    inboxEmail: inbox.email_address,
    cleanup: async () => {
      await fetch(`${API_URL}/v1/inboxes/${inbox.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${apiKey}` },
      }).catch(() => {});
    },
  };
}

/** Insert an admin API key into the DB and return the raw key string. Uses raw
 * SQL (not Drizzle) to avoid @myronai/db module resolution issues under tsx. */
async function provisionApiKey(): Promise<string> {
  const { createHash } = await import("node:crypto");
  const { connect } = await import("node:net");

  // Generate a random key
  const key = `myronai_live_${createHash("sha256").update(`${Date.now()}-${Math.random()}`).digest("hex").slice(0, 32)}`;
  const hash = createHash("sha256").update(key).digest("hex");
  const prefix = `${key.slice(0, 14)}…`;
  const keyId = `key_test_${Date.now()}`;

  // Use pg directly via the connection string
  const dbUrl = process.env.DATABASE_URL ?? "postgres://myronai:myronai@localhost:9550/myronai";
  const sql = (await import("postgres")).default(dbUrl);
  await sql`
    INSERT INTO api_keys (id, org_id, name, key_hash, prefix, scopes, role, created_at)
    VALUES (${keyId}, 'org_default', 'routing-test', ${hash}, ${prefix},
      ARRAY['inbox:read','inbox:write','inbox:delete','messages:read','messages:send','messages:reply','messages:forward','messages:delete','messages:search','drafts:create','drafts:read','drafts:approve','labels:read','labels:write','attachments:read','keys:manage','webhooks:manage','agents:manage','policies:manage','domains:manage','settings:manage','stream:read'],
      'admin', now())
    ON CONFLICT (id) DO NOTHING
  `;
  await sql.end();
  return key;
}

/** Sleep helper. */
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll a predicate until it returns truthy or timeout. */
export async function pollUntil<T>(
  fn: () => Promise<T>,
  timeoutMs = 10_000,
  intervalMs = 500,
): Promise<T> {
  const start = Date.now();
  let lastErr: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs);
  }
  throw new Error(`pollUntil timed out after ${timeoutMs}ms${lastErr ? `: ${lastErr}` : ""}`);
}
