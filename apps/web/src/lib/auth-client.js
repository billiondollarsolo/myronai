import { createAuthClient } from "better-auth/react";
import { twoFactorClient } from "better-auth/client/plugins";
/**
 * better-auth React client. Talks to /api/auth/* on the API (proxied via the
 * vite dev server / nginx in prod). Credentials included for cookie sessions.
 *
 * Using the `/react` entry gives us the `useSession()` hook with reactive
 * updates. Exposes signIn, signUp, signOut, useSession, and two-factor methods.
 */
export const authClient = createAuthClient({
    // Empty baseURL = relative URLs, proxied by Vite in dev (no CORS).
    // Set VITE_API_URL only for production where the API is on a different host.
    baseURL: import.meta.env.VITE_API_URL ?? "",
    plugins: [twoFactorClient()],
});
export const { signIn, signUp, signOut, useSession } = authClient;
