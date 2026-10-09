import { expect, test } from "@playwright/test";

/** The core journey: describe a product once, with a photo, then change stock, edit, and remove it. */
test("seller adds, restocks, edits and removes a product", async ({ page }) => {
  const title = `E2E test lamp ${Date.now()}`;
  const timings: Record<string, number> = {};
  const time = async (label: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    await fn();
    timings[label] = Date.now() - t;
  };

  await page.goto("/app/catalogue");
  await page.getByRole("link", { name: /add new/i }).click();
  await expect(page).toHaveURL(/\/app\/catalogue\/new/);

  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Description").fill("Brass desk lamp, working, light wear on the base.");
  await page.getByLabel("Price, £", { exact: true }).fill("24.50");
  await page.getByLabel("Quantity in stock").fill("3");
  await page.getByLabel("Condition").selectOption("used_good");
  await page.getByLabel("Brand").fill("Anglepoise");
  await page.getByLabel("Colour").fill("Brass");

  await time("photo upload", async () => {
    await page.locator('input[type="file"]').setInputFiles("docs/design/source/logo-original.png");
    await expect(page.getByText("Main", { exact: true })).toBeVisible({ timeout: 20_000 });
  });

  await time("save product", async () => {
    await page.getByRole("button", { name: "Save product" }).click();
    await expect(page.locator("main h1")).toHaveText(title, { timeout: 15_000 });
  });
  const productUrl = page.url();
  await expect(page.getByText("In stock").first()).toBeVisible();
  await expect(page.locator("main img").first()).toBeVisible();

  await time("set stock", async () => {
    await page.getByLabel("Set stock to").fill("5");
    await page.getByRole("button", { name: "Update stock everywhere" }).click();
    await expect(page.getByLabel("Set stock to")).toHaveValue("5", { timeout: 15_000 });
  });

  await page.goto("/app/catalogue");
  const row = page.getByRole("row", { name: new RegExp(title) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("5");
  await expect(row).toContainText("£24.50");

  await page.goto(productUrl);
  await page.getByRole("link", { name: "Edit details" }).click();
  const edited = `${title} edited`;
  await page.getByLabel("Title").fill(edited);
  await time("edit product", async () => {
    await page.getByRole("button", { name: /save/i }).click();
    await expect(page.locator("main h1")).toHaveText(edited, { timeout: 15_000 });
  });

  await page.getByLabel(/End this item on every channel/).check();
  await time("remove product", async () => {
    await page.getByRole("button", { name: "Remove product" }).click();
    await expect(page).toHaveURL(/\/app\/catalogue(\?|$)/, { timeout: 15_000 });
  });
  await expect(page.getByRole("row", { name: new RegExp(edited) })).toHaveCount(0);

  for (const [k, v] of Object.entries(timings)) test.info().annotations.push({ type: k, description: `${v} ms` });
});
