import { afterAll, describe, expect, it } from "vitest";
import { homeFor } from "@/lib/app-api/home";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

afterAll(async () => {
  await sql.end();
});

async function busyWorkspace(): Promise<{ ws: string; productId: string }> {
  const ws = await createWorkspaceFor(await createUser());
  const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
  await sql`insert into public.incidents (workspace_id, kind) values (${ws}, 'oversell'), (${ws}, 'push_dead')`;
  await sql`insert into public.incidents (workspace_id, kind, status) values (${ws}, 'drift', 'resolved')`;
  await sql`
    insert into public.return_requests (workspace_id, channel_account_id, sku_id, external_order_id, external_line_id, quantity, occurred_at)
    values (${ws}, ${f.accounts.ebay}, ${f.skuId}, 'o1', 'l1', 1, now())`;
  await sql`
    insert into public.activity_log (workspace_id, sku_id, level, message, created_at)
    values (${ws}, ${f.skuId}, 'info', 'eBay: 1 sold', now() - interval '1 minute'),
           (${ws}, null, 'warn', 'Etsy is slow', now())`;
  return { ws, productId: f.productId };
}

describe("Home", () => {
  it("counts what the web Dashboard counts, and links activity to its product", async () => {
    const { ws, productId } = await busyWorkspace();
    const home = await homeFor(ws);
    expect(home.stats).toEqual({
      marketplaces: 2,
      listingsSynced: 2,
      importedToCheck: 0,
      updatesWaiting: 0,
      needsAttention: 0,
      // The resolved drift and the stopped update (shown under Stopped updates) are not problems.
      problems: 1,
      returnsToDecide: 1,
    });
    expect(home.activity.map((a) => [a.message, a.productId, a.level])).toEqual([
      ["Etsy is slow", null, "warn"],
      ["eBay: 1 sold", productId, "info"],
    ]);
    expect(home.activity[0].when).toMatch(/^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2}$/);
    expect(home.cancelRequests).toEqual([]);
  });

  it("counts waiting and stopped updates and imports to check, lists cancel requests, and says who did what in a team", async () => {
    const owner = await createUser();
    const member = await createUser();
    const ws = await createWorkspaceFor(owner);
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    await sql`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, status)
      values (${ws}, ${f.accounts.ebay}, ${f.listings.ebay}, 'price', 'dead'),
             (${ws}, ${f.accounts.etsy}, ${f.listings.etsy}, 'stock', 'queued')`;
    // An imported listing not yet checked: matched to a SKU, active, not managed.
    const [imported] = await sql<{ id: string }[]>`
      insert into public.skus (workspace_id, product_id, sku) values (${ws}, ${f.productId}, ${`IMP-${Date.now()}`}) returning id`;
    await sql`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed)
      values (${ws}, ${f.accounts.etsy}, ${imported.id}, ${`imp-${Date.now()}`}, 'active', false)`;
    await sql`
      insert into public.activity_log (workspace_id, channel_account_id, sku_id, level, message, context, created_at)
      values (${ws}, ${f.accounts.ebay}, ${f.skuId}, 'warn', 'Buyer asked to cancel',
              ${sql.json({ cancel_requested_line: "line-1", cancel_requested_order: "206-1" })}, now() - interval '2 minutes'),
             (${ws}, null, ${f.skuId}, 'info', 'Stock set to 3', ${sql.json({ actor_user_id: member })}, now())`;

    const home = await homeFor(ws);
    expect(home.stats).toMatchObject({ updatesWaiting: 1, needsAttention: 1, importedToCheck: 1 });
    // The web counts the imported listing in "Listings synced" only once managed.
    expect(home.stats.listingsSynced).toBe(2);
    expect(home.cancelRequests).toEqual([
      { channel: "ebay", channelName: "eBay", orderId: "206-1", line: "line-1", title: expect.any(String) },
    ]);
    expect(home.activity[0]).toMatchObject({ message: "Stock set to 3", by: `${member}@test.local` });
    expect(home.activity[1].by).toBeNull();
  });

  it("never counts another workspace's data", async () => {
    await busyWorkspace();
    const empty = await homeFor(await createWorkspaceFor(await createUser()));
    expect(Object.values(empty.stats).every((n) => n === 0)).toBe(true);
    expect(empty.activity).toEqual([]);
  });
});
