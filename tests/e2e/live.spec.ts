import { expect, test } from "@playwright/test";

/**
 * Pages update by themselves: a change made in one tab (as a sale or webhook would make it) shows in
 * another open tab within seconds, with no reload. Logs the live connection's status for diagnosis.
 */
test("an open product page updates without a reload when stock changes elsewhere", async ({ page, context }) => {
  const title = `E2E live ${Date.now()}`;
  const realtime: string[] = [];
  page.on("console", (m) => {
    if (/realtime|websocket|live/i.test(m.text())) realtime.push(m.text());
  });
  page.on("websocket", (ws) => {
    realtime.push(`ws open ${new URL(ws.url()).host}`);
    ws.on("framereceived", (f) => {
      const t = typeof f.payload === "string" ? f.payload : "";
      if (/postgres_changes|phx_reply|system/.test(t)) realtime.push(`recv ${t.slice(0, 160)}`);
    });
    ws.on("close", () => realtime.push("ws closed"));
  });

  await page.goto("/app/catalogue/new");
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Description").fill("Live update check.");
  await page.getByLabel("Price, £", { exact: true }).fill("10");
  await page.getByLabel("Quantity in stock").fill("2");
  await page.getByRole("button", { name: "Save product" }).click();
  await expect(page.locator("main h1")).toHaveText(title, { timeout: 15_000 });
  const url = page.url();
  // Give the live connection time to join.
  await page.waitForTimeout(3_000);

  const other = await context.newPage();
  await other.goto(url);
  await other.getByLabel("Set stock to").fill("7");
  await other.getByRole("button", { name: "Update stock everywhere" }).click();
  await expect(other.getByLabel("Set stock to")).toHaveValue("7", { timeout: 15_000 });

  try {
    await expect(page.getByText("7", { exact: true }).first()).toBeVisible({ timeout: 10_000 });
  } finally {
    console.log(`live connection log:\n${realtime.join("\n")}`);
    await other.close();
    await page.getByLabel(/End this item on every channel/).check();
    await page.getByRole("button", { name: "Remove product" }).click();
  }
});
