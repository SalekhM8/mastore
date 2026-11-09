import { expect, test } from "@playwright/test";

const SCREENS = [
  ["Dashboard", "/app"],
  ["Products", "/app/catalogue"],
  ["Marketplaces", "/app/channels"],
  ["Updates", "/app/sync"],
  ["Returns", "/app/returns"],
  ["Billing", "/app/billing"],
] as const;

for (const [name, path] of SCREENS) {
  test(`seller opens ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const started = Date.now();
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    await expect(page.locator("main h1")).toBeVisible();
    const ms = Date.now() - started;
    test.info().annotations.push({ type: "load ms", description: String(ms) });
    expect(ms, "screen loads within 3 s").toBeLessThan(3000);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(1);
    expect(errors, "no browser errors").toEqual([]);
  });
}

test("seller moves between every screen with the menu", async ({ page, isMobile }) => {
  await page.goto("/app");
  for (const [name, path] of SCREENS.slice(1)) {
    if (isMobile) await page.getByRole("button", { name: /menu/i }).click();
    await page.getByRole("link", { name, exact: true }).first().click();
    await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
  }
});

test("a seller with a workspace never sees onboarding", async ({ page }) => {
  await page.goto("/app/onboarding");
  await expect(page).toHaveURL(/\/app(\?|$)/);
});

test("Add a marketplace offers the four live channels and nothing unlaunched", async ({ page }) => {
  await page.goto("/app/channels");
  for (const c of ["eBay", "Amazon", "TikTok Shop", "Etsy"]) {
    await expect(page.locator("main")).toContainText(c);
  }
  for (const c of ["Depop", "OnBuy"]) {
    await expect(page.locator("main")).not.toContainText(c);
  }
});
