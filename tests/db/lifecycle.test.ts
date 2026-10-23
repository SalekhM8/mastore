import { afterAll, describe, expect, it } from "vitest";
import { countSyncedListings } from "@/db/listings";
import { canRetryStopped, countStoppedUpdates, countWaitingUpdates, stoppedUpdates } from "@/db/push-jobs";
import { pendingCancelRequests, settleCancelRequest } from "@/db/sales";
import { homeFor } from "@/lib/app-api/home";
import { updatesFor } from "@/lib/app-api/orders";
import { decideReturn, OperationError } from "@/lib/operations/catalogue";
import { waitingCount } from "@/lib/operations/review";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/**
 * Everything that asks the seller to act must also be able to end: no count or banner that stays up
 * after its cause has gone, and no button that can't work.
 */

afterAll(async () => {
  await sql.end();
});

async function removeProduct(productId: string): Promise<void> {
  await sql`update public.products set deleted_at = now() where id = ${productId}`;
  await sql`update public.skus set deleted_at = now() where product_id = ${productId}`;
}

describe("stopped updates", () => {
  it("drop out once the listing ended, the product was removed or the shop lost its sign-in, and can't be retried", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy", "amazon"]);
    const jobs = await sql<{ id: string }[]>`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, status)
      values (${ws}, ${f.accounts.ebay}, ${f.listings.ebay}, 'stock', 'dead'),
             (${ws}, ${f.accounts.etsy}, ${f.listings.etsy}, 'stock', 'dead'),
             (${ws}, ${f.accounts.amazon}, ${f.listings.amazon}, 'stock', 'dead')
      returning id`;
    expect(await countStoppedUpdates(ws)).toBe(3);

    await sql`update public.channel_listings set status = 'ended' where id = ${f.listings.ebay}`;
    await sql`update public.channel_accounts set status = 'auth_revoked' where id = ${f.accounts.etsy}`;
    expect((await stoppedUpdates(ws)).map((j) => j.id)).toEqual([jobs[2].id]);
    expect(await canRetryStopped(ws, jobs[0].id)).toBe(false);
    expect(await canRetryStopped(ws, jobs[2].id)).toBe(true);

    await removeProduct(f.productId);
    expect(await countStoppedUpdates(ws)).toBe(0);
    expect(await canRetryStopped(ws, jobs[2].id)).toBe(false);
  });
});

describe("counts on Dashboard and Home", () => {
  it("updates waiting counts only what Mastore is sending; held ones are not on their way", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy", "amazon"]);
    await sql`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, status)
      values (${ws}, ${f.accounts.ebay}, ${f.listings.ebay}, 'stock', 'queued'),
             (${ws}, ${f.accounts.etsy}, ${f.listings.etsy}, 'stock', 'queued'),
             (${ws}, ${f.accounts.amazon}, ${f.listings.amazon}, 'stock', 'failed')`;
    expect(await countWaitingUpdates(ws)).toBe(3);
    await sql`update public.channel_accounts set sync_enabled = false where id = ${f.accounts.etsy}`;
    await sql`update public.channel_accounts set status = 'auth_revoked' where id = ${f.accounts.amazon}`;
    expect(await countWaitingUpdates(ws)).toBe(1);
  });

  it("listings synced counts live listings of products that exist, on connected shops", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const kept = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    const gone = await createListedProduct(ws, "stocked", ["ebay"]);
    expect(await countSyncedListings(ws)).toBe(3);
    await sql`update public.channel_listings set status = 'ended' where id = ${kept.listings.etsy}`;
    await removeProduct(gone.productId);
    expect(await countSyncedListings(ws)).toBe(1);
    await sql`update public.channel_accounts set deleted_at = now() where id = ${kept.accounts.ebay}`;
    expect(await countSyncedListings(ws)).toBe(0);
  });

  it("imported listings to check leaves out a product removed since, as the page does", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    await sql`update public.channel_listings set managed = false where id = ${f.listings.ebay}`;
    expect(await waitingCount(ws)).toBe(1);
    await removeProduct(f.productId);
    expect(await waitingCount(ws)).toBe(0);
  });
});

describe("a buyer's cancel request", () => {
  it("goes when the seller says it is dealt with, and when its shop is disconnected", async () => {
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    await sql`
      insert into public.activity_log (workspace_id, channel_account_id, sku_id, level, message, context)
      values (${ws}, ${f.accounts.ebay}, ${f.skuId}, 'warn', 'Buyer asked to cancel',
              ${sql.json({ cancel_requested_line: "l-1", cancel_requested_order: "o-1" })}),
             (${ws}, ${f.accounts.etsy}, ${f.skuId}, 'warn', 'Buyer asked to cancel',
              ${sql.json({ cancel_requested_line: "l-2", cancel_requested_order: "o-2" })})`;
    expect((await pendingCancelRequests(ws)).map((r) => r.line).sort()).toEqual(["l-1", "l-2"]);

    expect(await settleCancelRequest(ws, "l-1", { userId: owner, email: "o@test.local" })).toBe(true);
    expect(await settleCancelRequest(ws, "l-1", { userId: owner, email: "o@test.local" })).toBe(false);
    expect((await pendingCancelRequests(ws)).map((r) => r.line)).toEqual(["l-2"]);

    await sql`update public.channel_accounts set deleted_at = now() where id = ${f.accounts.etsy}`;
    expect(await pendingCancelRequests(ws)).toEqual([]);
  });
});

describe("a return of a product removed since", () => {
  it("can't be put back on sale (said plainly), and can still be decided as not restocked", async () => {
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const [r] = await sql<{ id: string }[]>`
      insert into public.return_requests (workspace_id, channel_account_id, sku_id, external_order_id, external_line_id, quantity, occurred_at)
      values (${ws}, ${f.accounts.ebay}, ${f.skuId}, 'o1', 'l1', 1, now()) returning id`;
    await removeProduct(f.productId);
    const actor = { workspaceId: ws, userId: owner };
    await expect(decideReturn(actor, r.id, true)).rejects.toBeInstanceOf(OperationError);
    await expect(decideReturn(actor, r.id, true)).rejects.toThrow(/Restore it from Removed products first/);
    expect(await decideReturn(actor, r.id, false)).toMatchObject({ restocked: false, alreadyDecided: false });
  });
});

describe("a marketplace failing a health check", () => {
  it("shows on Home and Updates with what failed, and goes once the check passes", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const failed = {
      checked_at: new Date().toISOString(),
      ok: false,
      failed: [{ check: "orders", label: "read your orders", message: "eBay is down." }],
    };
    await sql`update public.channel_accounts set status = 'degraded', account_settings = ${sql.json({ health: failed })} where id = ${f.accounts.ebay}`;
    expect((await homeFor(ws)).trouble).toEqual([
      { accountId: f.accounts.ebay, channelName: "eBay", lines: ["Can't read your orders: eBay is down."] },
    ]);
    expect((await updatesFor(ws, true)).trouble).toHaveLength(1);
    await sql`update public.channel_accounts set status = 'healthy', account_settings = ${sql.json({ health: { ...failed, ok: true, failed: [] } })} where id = ${f.accounts.ebay}`;
    expect((await homeFor(ws)).trouble).toEqual([]);
  });
});

describe("a member asked to get the owner to act", () => {
  it("is told who the owner is", async () => {
    const owner = await createUser();
    const ws = await createWorkspaceFor(owner);
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    await sql`insert into public.incidents (workspace_id, kind, channel_account_id) values (${ws}, 'auth_revoked', ${f.accounts.ebay})`;
    const p = (await updatesFor(ws, false)).problems[0];
    expect(p?.note).toBe(
      `Ask the workspace owner, ${owner}@test.local, to reconnect it, or to disconnect it if you no longer sell there.`,
    );
    expect(p?.alternative).toBeNull();
  });
});
