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

test("empty inbox shows the 'No messages' list state (single-pane)", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threadCount = await firstThreadLink(page).count();
  test.skip(threadCount > 0, "Inbox has messages; empty state only shows when empty.");

  // Single-pane layout: no side reader / "Select a conversation" pane anymore.
  // The empty folder shows the list-level "No messages" state instead.
  await expect(page.getByText("No messages")).toBeVisible();
  await expect(page.getByText("Select a conversation")).toHaveCount(0);
});

test("thread list is full-width single-pane (no fixed 320px column)", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  // The list container should span (near) the full content area — not a 320px
  // (w-80) column. Assert it is comfortably wider than the old cap.
  const list = page.locator("ul").first();
  const threadCount = await firstThreadLink(page).count();
  test.skip(threadCount === 0, "Empty inbox — no list to measure. Seed via SMTP to run.");
  const box = await list.boundingBox();
  expect(box, "list should render").toBeTruthy();
  expect(box!.width).toBeGreaterThan(400);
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

test("opening a thread hides the list; back returns to the full-width list", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threads = firstThreadLink(page);
  const count = await threads.count();
  test.skip(count === 0, "No messages to open. Seed a message via SMTP (localhost:9555).");

  await threads.first().click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox\/[^/]+$/, { timeout: 20_000 });
  // Single-pane: the reader replaces the list — the list <ul> is gone.
  await expect(page.locator("ul")).toHaveCount(0);
  await assertReaderPane(page);

  // Back returns to the full-width list.
  await page.goBack();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox$/, { timeout: 20_000 });
  await expect(firstThreadLink(page).first()).toBeVisible();
});

test("row checkbox selects without navigating", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threads = firstThreadLink(page);
  const count = await threads.count();
  test.skip(count === 0, "No messages to select. Seed a message via SMTP (localhost:9555).");

  const urlBefore = page.url();
  const checkbox = page.getByRole("checkbox").nth(1); // 0 is the header select-all
  await checkbox.check();

  // Checkbox must NOT navigate to the thread route.
  await expect(page).toHaveURL(urlBefore);
  // Selection toolbar appears with a count.
  await expect(page.getByText(/\d+ selected/)).toBeVisible();
});

test("selecting two rows + Archive fires ONE batch call and clears them", async ({ page }) => {
  await expect(page).toHaveURL(/\/mail\/[^/]+\/inbox/, { timeout: 20_000 });

  const threads = firstThreadLink(page);
  const count = await threads.count();
  test.skip(count < 2, "Need >=2 messages to test bulk archive. Seed via SMTP (localhost:9555).");

  const boxes = page.getByRole("checkbox");
  await boxes.nth(1).check();
  await boxes.nth(2).check();
  await expect(page.getByText("2 selected")).toBeVisible();

  // Count exactly one POST to batch-update for the Archive action.
  let batchCalls = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && req.url().includes("/v1/threads/batch-update")) batchCalls++;
  });

  await page.getByRole("button", { name: "Archive" }).first().click();

  // Selection clears (toolbar returns to folder title) after the batch succeeds.
  await expect(page.getByText("2 selected")).toHaveCount(0, { timeout: 20_000 });
  expect(batchCalls, "exactly one batch-update call").toBe(1);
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
