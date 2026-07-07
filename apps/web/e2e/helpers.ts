import { expect, type Page } from "@playwright/test";

/** A fresh, unique test account. Signup auto-provisions a personal mailbox. */
export interface TestAccount {
  name: string;
  email: string;
  password: string;
}

export function uniqueAccount(): TestAccount {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return {
    name: `E2E User ${stamp}`,
    email: `e2e+${stamp}@example.com`,
    password: "e2e-Password-123!",
  };
}

/**
 * Go to /login, switch to Sign up, create `account`, and wait until the mail
 * AppShell is rendered (sidebar brand "MyronAI" visible). Returns after the
 * app has landed on a /mail route.
 */
export async function signUp(page: Page, account: TestAccount): Promise<void> {
  await page.goto("/login");

  // The signin form is shown first; flip to signup via the toggle button.
  await page.getByRole("button", { name: "Sign up" }).click();

  // Signup adds a Name field — its presence confirms we're in signup mode.
  await expect(page.getByText("Create your account")).toBeVisible();

  // Labels are plain <label> (not htmlFor-associated), so target inputs by type.
  await page.locator('input[type="email"]').fill(account.email);
  await page.locator('input[type="password"]').fill(account.password);
  // The Name input is the only text input rendered above email in signup mode.
  await page.locator("form input").first().fill(account.name);

  await page.getByRole("button", { name: "Create account" }).click();

  await expectInMailApp(page);
}

/** Sign in an existing account and land in the mail app. */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  // Ensure we're on the signin form (default), fill and submit.
  await expect(page.getByText("Sign in to your mailbox")).toBeVisible();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expectInMailApp(page);
}

/**
 * Assert we've landed in the authenticated mail app: URL is under /mail and the
 * sidebar (AppShell) is rendered. The mail index redirects to
 * /mail/:inboxId/inbox once the personal mailbox exists.
 */
export async function expectInMailApp(page: Page): Promise<void> {
  await page.waitForURL(/\/mail(\/|$)/, { timeout: 30_000 });
  // AppShell sidebar brand.
  await expect(
    page.getByRole("complementary").getByText("MyronAI"),
  ).toBeVisible({ timeout: 20_000 });
}
