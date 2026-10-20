import { expect, type Page, test } from "@playwright/test";
import postgres from "postgres";

/**
 * A product that arrives from a marketplace (TikTok announces one; Mastore imports it) shows on an
 * open Products page with no reload: while the page is open, and after the connection was down, as
 * when Safari pauses a background tab. Writes straight to the test seller's workspace, then removes it.
 * Needs DATABASE_URL: `set -a; source .env.local; set +a; pnpm test:e2e tests/e2e/arrival.spec.ts`.
 */
const sql = postgres(process.env.DATABASE_URL as string, { prepare: false });
const made: string[] = [];

async function arrive(workspaceId: string, title: string): Promise<void> {
  const [p] = await sql<{ id: string }[]>`
    insert into public.products (workspace_id, title, description, base_price_minor, item_type)
    values (${workspaceId}, ${title}, '', 500, 'stocked') returning id`;
  made.push(p?.id as string);
  await sql`insert into public.skus (workspace_id, product_id, sku) values (${workspaceId}, ${p?.id as string}, ${`ARR-${Date.now()}`})`;
  await sql`insert into public.activity_log (workspace_id, message) values (${workspaceId}, ${`TikTok Shop: ${title} found and added.`})`;
}

async function workspace(): Promise<string> {
  const [w] = await sql<{ workspace_id: string }[]>`
    select m.workspace_id from public.workspace_members m join auth.users u on u.id = m.user_id
    where u.email = 'perf-test@mastorehq.com' limit 1`;
  return w?.workspace_id as string;
}

async function openProducts(page: Page): Promise<void> {
  await page.goto("/app/catalogue");
  // Give the live connection time to join.
  await page.waitForTimeout(3_000);
}

test.afterAll(async () => {
  for (const id of made) {
    await sql`update public.skus set deleted_at = now() where product_id = ${id}`;
    await sql`update public.products set deleted_at = now() where id = ${id}`;
  }
  await sql.end();
});

test("a product from a marketplace appears on an open Products page", async ({ page }) => {
  const ws = await workspace();
  await openProducts(page);
  const title = `Arrival check ${Date.now()}`;
  await arrive(ws, title);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 15_000 });
});

test("a product that arrived while the connection was down appears when it comes back", async ({ page, context }) => {
  const ws = await workspace();
  await openProducts(page);
  await context.setOffline(true);
  await page.waitForTimeout(1_000);
  const title = `Arrival while away ${Date.now()}`;
  await arrive(ws, title);
  await page.waitForTimeout(1_000);
  await context.setOffline(false);
  await expect(page.getByText(title).first()).toBeVisible({ timeout: 20_000 });
});
