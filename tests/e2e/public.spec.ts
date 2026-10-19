import { expect, test } from "@playwright/test";

test.use({ storageState: { cookies: [], origins: [] } });

const PAGES = [
  ["/", /Manage/],
  ["/pricing", /£25/],
  ["/contact", /Talk to us/],
  ["/privacy", /Privacy/],
  ["/terms", /terms/i],
  ["/login", /Sign in/i],
  ["/signup", /account|Start/i],
  ["/forgot", /password/i],
] as const;

for (const [path, text] of PAGES) {
  test(`visitor opens ${path}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    const started = Date.now();
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("body")).toContainText(text);
    const ms = Date.now() - started;
    test.info().annotations.push({ type: "load ms", description: String(ms) });
    expect(ms, "page loads within 3 s").toBeLessThan(3000);
    // No sideways scrolling on any width.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(1);
    expect(errors, "no browser errors").toEqual([]);
  });
}

test("visitor goes from home to pricing to sign-up", async ({ page }) => {
  await page.goto("/");
  await page
    .getByRole("link", { name: /pricing/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/pricing/);
  await page
    .getByRole("link", { name: /start free|start the trial/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/signup/);
});

test("app pages send a signed-out visitor to sign in", async ({ page }) => {
  await page.goto("/app/catalogue");
  await expect(page).toHaveURL(/\/login/);
});
