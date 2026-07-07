import { test, expect, type Page } from "@playwright/test";
import { uniqueAccount, signUp, type TestAccount } from "./helpers";

/**
 * Mail flows. The critical case here is the regression test for the
 * missing-<Outlet/> bug in mail/$inboxId/$folder.tsx: opening a thread must
 * render the $threadId child route (the reader pane) rather than being
 * swallowed by a hardcoded pane.
 */

let account: TestAccount;

test.beforeEach(async ({ page }) => {
  account = uniqueAccount();
  await signUp(page, account);
});

test("inbox renders after signup", async ({ page }) => {
  // The mail index redirects to /mail/:inboxId/inbox for the personal mailbox.
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  // The folder view header shows the "Inbox" label for the thread list column.
  await expect(page.getByText("Inbox", { exact: true }).first()).toBeVisible();

  // Either threads are listed or the empty state renders — both are valid.
  const emptyState = page.getByText("No messages");
  const firstThread = firstThreadLink(page);
  await expect(emptyState.or(firstThread.first())).toBeVisible({ timeout: 20_000 });
});

test("empty inbox shows the 'Select a conversation' reader placeholder", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threadCount = await firstThreadLink(page).count();
  test.skip(threadCount > 0, "Inbox has messages; placeholder only shows when empty.");

  // With no thread open, the reader pane shows the empty placeholder (proving
  // the pane region renders even without a child route).
  await expect(page.getByText("Select a conversation")).toBeVisible();
});

test("opening a thread renders the reader pane with reply controls (Outlet regression)", async ({
  page,
}) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threads = firstThreadLink(page);
  const count = await threads.count();
  test.skip(
    count === 0,
    "No messages in the fresh inbox — cannot exercise thread open. Seed a message via SMTP (localhost:9555) to run this assertion.",
  );

  // Click the first thread in the list. This must navigate to the $threadId
  // child route and render it through the folder route's <Outlet/>.
  await threads.first().click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox\/[^/]+$/, { timeout: 20_000 });

  await assertReaderPane(page);
});

test("navigating directly to a thread URL renders the reader pane", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threads = firstThreadLink(page);
  const count = await threads.count();
  test.skip(
    count === 0,
    "No messages in the fresh inbox — cannot resolve a thread URL to navigate to.",
  );

  // Derive a concrete thread URL from the first list item's href, then hard
  // navigate to it (exercises the layout route rendering its child on load).
  const href = await threads.first().getAttribute("href");
  expect(href, "thread link should have an href").toBeTruthy();
  await page.goto(href!);

  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox\/[^/]+$/);
  await assertReaderPane(page);
});

// ── helpers ──────────────────────────────────────────────────────────────────

/** Links in the thread list point at the $threadId route. */
function firstThreadLink(page: Page) {
  return page.locator('a[href*="/mail/"][href*="/inbox/"]');
}

/**
 * Assert the reader pane ($threadId route) actually rendered. This is the core
 * regression assertion for the Outlet bug: the message body area plus BOTH
 * reply buttons must be visible.
 */
async function assertReaderPane(page: Page) {
  // Reply composer + both action buttons live in the reader pane footer.
  await expect(page.getByPlaceholder("Reply…")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Reply all" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send reply" })).toBeVisible();

  // The message body region renders as a <pre>; assert at least one exists.
  await expect(page.locator("pre").first()).toBeVisible();
}
