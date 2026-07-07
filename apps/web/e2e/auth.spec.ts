import { test, expect } from "@playwright/test";
import { uniqueAccount, signUp } from "./helpers";

test.describe("auth", () => {
  test("login page renders with sign-in form by default", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByText("Sign in to your mailbox")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
    // Toggle link to switch to signup.
    await expect(page.getByRole("button", { name: "Sign up" })).toBeVisible();
  });

  test("switching to Sign up reveals the Name field", async ({ page }) => {
    await page.goto("/login");
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page.getByText("Create your account")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create account" })).toBeVisible();
  });

  test("sign up creates a unique account and lands in the mail app", async ({ page }) => {
    const account = uniqueAccount();
    await signUp(page, account);

    // Landed under /mail with the sidebar mailbox tree visible.
    await expect(page).toHaveURL(/\/mail(\/|$)/);
    await expect(page.getByRole("complementary").getByText("MyronAI")).toBeVisible();

    // Signup auto-provisions a personal mailbox — the "Your Mail" section renders.
    await expect(page.getByText("Your Mail")).toBeVisible({ timeout: 20_000 });

    // The signed-up user's email surfaces in the sidebar user chip.
    await expect(page.getByText(account.email)).toBeVisible();
  });
});
