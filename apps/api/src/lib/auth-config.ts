/* eslint-disable @typescript-eslint/no-explicit-any */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { customSession, twoFactor } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { env } from "@myronai/config";
import { db, schema } from "@myronai/db";

// We keep the better-auth instance typed as `any` at the export boundary.
// better-auth's return type embeds a transitive zod v4 generic that TS can't
// name without zod@4 as a direct dependency; consumers only need `auth.api.*`
// and `auth.handler`, which work fine untyped here.

let _auth: any = null;

/**
 * better-auth singleton. Wires email/password, sessions, TOTP MFA, and
 * social/OIDC login. Uses our Drizzle schema + postgres pool.
 *
 * Tables (user, session, account, verification, two_factor) are defined in
 * @myronai/db and match better-auth's expected names. Routes mount via
 * `auth.handler` in routes/auth.ts; the WebUI uses createAuthClient.
 */
export function getAuth(): any {
  if (_auth) return _auth;
  _auth = betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
        twoFactor: schema.twoFactor,
      },
    }),
    secret: env().BETTER_AUTH_SECRET,
    baseURL: env().BETTER_AUTH_URL,
    // trustedOrigins must include all web UI origins, otherwise better-auth
    // rejects cross-origin sign-in with MISSING_OR_NULL_ORIGIN.
    trustedOrigins: [
      env().WEB_URL,
      "http://localhost:5173",
      "http://localhost:5174",
      "http://localhost:9556",
      ...(process.env.EXTRA_CORS_ORIGINS?.split(",").map((s) => s.trim()) ?? []),
    ].filter(Boolean) as string[],

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false, // self-hosted; verify via UI later
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },

    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // refresh daily
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },

    // ── TOTP two-factor + custom session (inject role/agent_roles) ─────────
    plugins: [
      twoFactor({
        issuer: "MyronAI",
        skipVerificationOnEnable: false,
      }),
      // customSession augments the session response with our app-level fields
      // (role, org_id, agent_roles) so the WebUI can gate nav/routes without
      // a separate /v1/whoami round-trip on every page load.
      // IMPORTANT: must return the full {user, session} shape so better-auth's
      // React client (useSession) sees session.user correctly.
      customSession(async ({ user, session }) => {
        const userRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, user.id))
          .limit(1);
        const dbUser = userRows[0];

        const assignments = await db
          .select()
          .from(schema.user_agent_roles)
          .where(eq(schema.user_agent_roles.user_id, user.id));

        return {
          user: {
            ...user,
            role: dbUser?.role ?? "member",
            org_id: dbUser?.org_id ?? null,
            agent_roles: assignments.map((a) => ({ agent_id: a.agent_id, role: a.role })),
          },
          session,
        } as any;
      }),
    ],

    // ── Social / OIDC (only enabled when creds are present) ────────────────
    socialProviders: buildSocialProviders(),

    // Attach org_id to new users (every user → default org in single-org mode).
    // The before-create hook mutates the user object before insert.
    databaseHooks: {
      user: {
        create: {
          // Inject the default org id before insert. Cast to satisfy the
          // strict BeforeCreateHook signature.
          before: async (user: any) => {
            user.org_id = process.env.DEFAULT_ORG_ID ?? "org_default";
            return user as any;
          },
          // After the user is committed, auto-provision a personal mailbox.
          // Fault-tolerant: if this fails, signup still succeeds (admin can
          // provision a mailbox later).
          after: async (user: any) => {
            try {
              await provisionPersonalMailbox(user);
            } catch (e) {
              console.error("[auth] personal mailbox provisioning failed:", e);
            }
            // Audit: auth.signup
            try {
              const { recordAudit } = await import("./audit.js");
              recordAudit({
                org_id: user.org_id ?? process.env.DEFAULT_ORG_ID ?? "org_default",
                actor_type: "system",
                actor_id: user.id,
                action: "auth.signup",
                target_type: "user",
                target_id: user.id,
                metadata: { email: user.email },
              });
            } catch { /* fault-tolerant */ }
          },
        },
      },
      session: {
        create: {
          // Audit: auth.signin (a session is created on successful sign-in)
          after: async (session: any) => {
            try {
              const { recordAudit } = await import("./audit.js");
              const userRows = await db.select({ org_id: schema.users.org_id, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
              const orgId = userRows[0]?.org_id ?? process.env.DEFAULT_ORG_ID ?? "org_default";
              recordAudit({
                org_id: orgId,
                actor_type: "user",
                actor_id: session.userId,
                action: "auth.signin",
                target_type: "session",
                target_id: session.id,
                metadata: { email: userRows[0]?.email ?? null },
                ip: session.ipAddress ?? undefined,
              });
            } catch { /* fault-tolerant */ }
          },
        },
        delete: {
          // Audit: auth.signout (session revoked/expired)
          before: async (session: any) => {
            try {
              const { recordAudit } = await import("./audit.js");
              const userRows = await db.select({ org_id: schema.users.org_id }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
              const orgId = userRows[0]?.org_id ?? process.env.DEFAULT_ORG_ID ?? "org_default";
              recordAudit({
                org_id: orgId,
                actor_type: "user",
                actor_id: session.userId,
                action: "auth.signout",
                target_type: "session",
                target_id: session.id,
              });
            } catch { /* fault-tolerant */ }
          },
        },
      },
    },

    advanced: { crossSubDomainCookies: { enabled: false } },
  });
  return _auth;
}

/** Lazy proxy so `auth.api.*` / `auth.handler` resolve the singleton on first use. */
export const auth: any = new Proxy(
  {},
  {
    get(_t, prop) {
      const a = getAuth();
      const val = a[prop];
      return typeof val === "function" ? val.bind(a) : val;
    },
  },
);

export interface Session {
  user: { id: string; email: string; name?: string | null; image?: string | null };
  session: { id: string; userId: string; expiresAt: Date };
}

/** Build socialProviders conditionally — only providers with configured creds. */
function buildSocialProviders(): Record<string, { clientId: string; clientSecret: string }> {
  const providers: Record<string, { clientId: string; clientSecret: string }> = {};
  const e = env();
  if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) {
    providers.google = { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET };
  }
  if (e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET) {
    providers.github = { clientId: e.GITHUB_CLIENT_ID, clientSecret: e.GITHUB_CLIENT_SECRET };
  }
  return providers;
}

/**
 * Derive a URL-safe local part from an email/name. Strips the domain, sanitizes
 * to lowercase letters, numbers, dots, and hyphens.
 */
function deriveLocalPart(email: string, name?: string | null): string {
  // Prefer the part before @ from the email
  const fromEmail = email.split("@")[0]?.toLowerCase().replace(/[^a-z0-9.-]/g, "");
  if (fromEmail && fromEmail.length >= 2) return fromEmail;
  // Fall back to name
  if (name) {
    const fromName = name.toLowerCase().replace(/[^a-z0-9.]/g, ".").replace(/\.+/g, ".");
    if (fromName.length >= 2) return fromName;
  }
  // Last resort
  return "user";
}

/**
 * Auto-provision a personal mailbox for a newly-created user. Resolves the
 * default domain, derives a local part, handles collisions, and creates the
 * inbox + primary alias.
 */
async function provisionPersonalMailbox(user: { id: string; email: string; name?: string | null; org_id?: string }): Promise<void> {
  const orgId = user.org_id ?? process.env.DEFAULT_ORG_ID ?? "org_default";

  // Resolve default domain
  const domainRows = await db
    .select()
    .from(schema.domains)
    .where(and(eq(schema.domains.org_id, orgId), eq(schema.domains.is_default, true)))
    .limit(1);
  const domain = domainRows[0] ?? (await db.select().from(schema.domains).where(eq(schema.domains.org_id, orgId)).limit(1))[0];
  if (!domain) return; // no domain configured → skip

  // Derive local part + handle collision
  let localPart = deriveLocalPart(user.email, user.name);
  let emailAddr = `${localPart}@${domain.name}`;
  for (let i = 2; i < 100; i++) {
    const existing = await db
      .select({ id: schema.inboxes.id })
      .from(schema.inboxes)
      .where(eq(schema.inboxes.email_address, emailAddr))
      .limit(1);
    if (!existing[0]) break;
    localPart = `${deriveLocalPart(user.email, user.name)}${i}`;
    emailAddr = `${localPart}@${domain.name}`;
  }

  // Create the personal mailbox
  const inboxId = `inbox_${Math.random().toString(36).slice(2, 22)}`;
  await db.insert(schema.inboxes).values({
    id: inboxId,
    org_id: orgId,
    domain_id: domain.id,
    email_address: emailAddr,
    local_part: localPart,
    user_id: user.id,
    type: "personal",
    display_name: user.name ?? user.email,
  });

  // Create the primary alias record
  await db.insert(schema.mailbox_aliases).values({
    id: `al_${Math.random().toString(36).slice(2, 20)}`,
    org_id: orgId,
    mailbox_id: inboxId,
    email_address: emailAddr,
    domain_id: domain.id,
    type: "primary",
  });

  console.log(`[auth] provisioned personal mailbox ${emailAddr} for ${user.email}`);
}
