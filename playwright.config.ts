import { defineConfig, devices } from "@playwright/test";

/**
 * Seller journeys, end to end, against a running Mastore (production by default).
 * Uses the installed Google Chrome; nothing is downloaded. Signs in as the perf-test account only.
 * Run: pnpm test:e2e   (E2E_BASE_URL=http://localhost:3000 to aim at the dev server)
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://mastorehq.com",
    channel: "chrome",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    {
      name: "desktop",
      use: { viewport: { width: 1440, height: 900 }, storageState: "tests/e2e/.auth/seller.json" },
      dependencies: ["setup"],
    },
    {
      name: "phone",
      use: {
        ...devices["iPhone 13"],
        defaultBrowserType: "chromium",
        storageState: "tests/e2e/.auth/seller.json",
      },
      dependencies: ["setup"],
      testIgnore: /product\.spec\.ts/,
    },
  ],
});
