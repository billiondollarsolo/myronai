import { test, expect, type Page } from "@playwright/test";
import { uniqueAccount, signUp, signIn } from "./helpers";

/**
 * Admin flows. A signed-up user defaults to the `member` role, and __root.tsx
 * redirects non-admins away from /admin. To exercise the admin UI provide admin
 * credentials via env:
 *
 *   E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... pnpm test:e2e
 *
 * Without them we sign up a fresh user and probe whether it can reach /admin
 * (some deployments promote the first user to owner). If the user is redirected
 * to /mail, the admin assertions are skipped gracefully.
 *
 * The core value of this suite: visit every admin page and assert its distinct
 * header renders — catching missing-<Outlet/> / stub / error-boundary bugs that
 * leave a blank pane.
 */

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD;

// Each admin route + a stable heading that only renders when the page mounts.
const ADMIN_PAGES: { path: string; heading: string }[] = [
  { path: "/admin", heading: "Admin Dashboard" },
  { path: "/admin/users", heading: "Users" },
  { path: "/admin/agents", heading: "Agents" },
  { path: "/admin/groups", heading: "Mail Groups" },
  { path: "/admin/domains", heading: "Domains & deliverability" },
  { path: "/admin/dmarc", heading: "DMARC reports" },
  { path: "/admin/keys", heading: "API keys" },
  { path: "/admin/webhooks", heading: "Webhooks" },
  { path: "/admin/policies", heading: "Approval policies" },
  { path: "/admin/suppressions", heading: "Suppressions" },
  { path: "/admin/billing", heading: "Billing & usage" },
  { path: "/admin/settings", heading: "Org settings" },
  { path: "/admin/audit", heading: "Audit Log" },
];

/** Sign in as admin if creds given, else sign up. Returns true if /admin is reachable. */
async function ensureAdmin(page: Page): Promise<boolean> {
  if (ADMIN_EMAIL && ADMIN_PASSWORD) {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  } else {
    await signUp(page, uniqueAccount());
  }

  // Probe: navigate to /admin. Non-admins are redirected to /mail by the root
  // guard. Detect admin by whether the AdminShell actually mounts (its unique
  // "Back to Mail" link) rather than by the URL — the client-side redirect
  // settles a tick after goto(), so a URL check here races and misreports.
  await page.goto("/admin");
  return page
    .getByRole("link", { name: "Back to Mail" })
    .isVisible({ timeout: 5_000 })
    .catch(() => false);
}

test.describe("admin", () => {
  test("each admin page renders without a blank pane", async ({ page }) => {
    const isAdmin = await ensureAdmin(page);
    test.skip(
      !isAdmin,
      "Signed-in user is not an admin (redirected to /mail). Set E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD to run admin assertions.",
    );

    // The AdminShell sidebar must render (proves the admin layout mounted).
    // "Back to Mail" is unique to the AdminShell aside.
    await expect(page.getByRole("link", { name: "Back to Mail" })).toBeVisible();

    for (const { path, heading } of ADMIN_PAGES) {
      await test.step(`renders ${path}`, async () => {
        await page.goto(path);
        await expect(page).toHaveURL(new RegExp(path.replace(/\//g, "\\/") + "\\/?$"));

        // A stable heading proves the page component mounted (not a blank
        // reader pane from a missing Outlet or an error boundary).
        await expect(
          page.getByRole("heading", { name: heading }),
        ).toBeVisible({ timeout: 20_000 });

        // The AdminShell sidebar should still be present alongside content.
        await expect(page.getByRole("link", { name: "Back to Mail" })).toBeVisible();

        // No visible error-boundary text should be on screen.
        await expect(page.getByText(/something went wrong/i)).toHaveCount(0);
      });
    }
  });

  test("Back to Mail returns to the mail app", async ({ page }) => {
    const isAdmin = await ensureAdmin(page);
    test.skip(!isAdmin, "Not an admin — skipping admin navigation test.");

    await page.goto("/admin");
    await page.getByRole("link", { name: "Back to Mail" }).click();
    await expect(page).toHaveURL(/\/mail(\/|$)/);
    await expect(page.getByRole("complementary").getByText("MyronAI")).toBeVisible();
  });
});
