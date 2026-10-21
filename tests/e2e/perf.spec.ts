import { writeFileSync } from "node:fs";
import { test } from "@playwright/test";

/**
 * Page speed as a signed-in seller: for each page, the server's time to first byte and the time until
 * the page is usable (load event), median of three full loads; then a sidebar click from the
 * Dashboard, which is what moving around the app feels like. Writes tests/e2e/.perf/<project>.json.
 * Run: pnpm exec playwright test perf --project=desktop
 */

const PAGES = [
  "/app",
  "/app/catalogue",
  "/app/catalogue/publish",
  "/app/catalogue/review",
  "/app/channels",
  "/app/sync",
  "/app/sync/activity",
  "/app/sales",
  "/app/returns",
  "/app/team",
  "/app/assistants",
  "/app/billing",
  "/app/account",
];

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

test("page speed", async ({ page }, info) => {
  test.setTimeout(300_000);
  const rows: { path: string; ttfb: number; server: number; load: number; jsKb: number; nav?: number }[] = [];

  // A product page too, the busiest one.
  await page.goto("/app/catalogue");
  const productLinks = page.locator('a[href^="/app/catalogue/0"]');
  const first = (await productLinks.count()) > 0 ? await productLinks.first().getAttribute("href") : null;
  const paths = first ? [...PAGES, first] : PAGES;

  for (const path of paths) {
    const ttfb: number[] = [];
    const server: number[] = [];
    const load: number[] = [];
    let js = 0;
    for (let i = 0; i < 3; i++) {
      await page.goto(path, { waitUntil: "load" });
      const t = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return {
          ttfb: n.responseStart - n.requestStart,
          server: n.responseEnd - n.requestStart,
          load: n.loadEventEnd - n.startTime,
          js: (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
            .filter((r) => r.name.endsWith(".js"))
            .reduce((a, r) => a + (r.transferSize || 0), 0),
        };
      });
      ttfb.push(Math.round(t.ttfb));
      server.push(Math.round(t.server));
      load.push(Math.round(t.load));
      js = Math.max(js, Math.round(t.js / 1024));
    }
    rows.push({ path, ttfb: median(ttfb), server: median(server), load: median(load), jsKb: js });
  }

  // Moving around: click each sidebar link from the Dashboard; time until the new page's heading shows.
  for (const row of rows.filter((r) => PAGES.includes(r.path) && r.path !== "/app")) {
    const link = page.locator(`nav a[href="${row.path}"]`).first();
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      await page.goto("/app", { waitUntil: "load" });
      if ((await link.count()) === 0) break;
      // Timed in the page, every frame: Playwright's own waits poll at widening intervals.
      const shown = page.evaluate(
        (prev) =>
          new Promise<number>((resolve) => {
            const t0 = performance.now();
            const tick = () => {
              const h = document.querySelector("main h1")?.textContent ?? "";
              if (h && h !== prev) resolve(performance.now() - t0);
              else requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }),
        (await page.locator("main h1").first().textContent()) ?? "",
      );
      await link.click();
      times.push(Math.round(await shown));
    }
    if (times.length) row.nav = median(times);
  }

  console.table(rows);
  writeFileSync(`tests/e2e/.perf/${info.project.name}.json`, JSON.stringify(rows, null, 2));
});
