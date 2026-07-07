import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright config for the MyronAI web app.
 *
 * Assumes the full dev stack is ALREADY running (this config does NOT start a
 * server):
 *   - web app       http://localhost:9556  (baseURL below)
 *   - API           http://localhost:9554
 *   - inbound SMTP  localhost:9555
 *
 * Run with:  pnpm test:e2e   (after `pnpm test:e2e:install` once).
 */
export default defineConfig({
  testDir: "e2e",
  // One retry so `trace: "on-first-retry"` produces a trace on flakes.
  retries: 1,
  // Serialize files: signup/admin flows share cookie + server state.
  workers: 1,
  fullyParallel: false,
  reporter: [["list"], ["html", { open: "never" }]],
  timeout: 60_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: "http://localhost:9556",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
