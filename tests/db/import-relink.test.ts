import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPendingListing, createProductWithSku } from "@/db/catalogue";
import { getChannelAccount } from "@/db/channel-accounts";
import type { RemoteListing } from "@/domain/channels/types";
import { importPage } from "@/jobs/import";
import { createUser, createWorkspaceFor, sql } from "./setup";

/**
 * Importing a shop that already holds listings Mastore published (TikTok app review, 20 Oct 2026:
 * "Import failed: unexpected error"). A Mastore listing whose marketplace id changed is adopted, a
 * second live listing of the same SKU is skipped, and neither stops the rest of the import.
 */

let ws: string;
let account: string;

function remote(id: string, sku: string, title: string): RemoteListing {
  return {
    externalListingId: id,
    externalIds: { productId: id },
    title,
    sku,
    quantity: 2,
    price: { amountMinor: 1500, currency: "GBP" },
    status: "active",
    photoUrls: [],
  };
}

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
  const [a] = await sql<{ id: string }[]>`
    insert into public.channel_accounts (workspace_id, channel, external_account_id, display_name, marketplace, status, sync_enabled)
    values (${ws}, 'tiktok', ${`shop-${randomUUID().slice(0, 6)}`}, 'Test shop', 'GB', 'healthy', true) returning id`;
  account = a?.id as string;
});
afterAll(async () => {
  await sql.end();
});

describe("import into a shop Mastore already publishes to", () => {
  it("adopts the marketplace id for a listing Mastore made, skips a duplicate, and imports the rest", async () => {
    const book = await createProductWithSku({
      workspaceId: ws,
      title: "Book C",
      itemType: "stocked",
      priceMinor: 1500,
      sku: "MAS-BOOKC",
    });
    const pendingId = await createPendingListing({
      workspaceId: ws,
      channelAccountId: account,
      skuId: book.skuId,
      priceMinor: 1500,
      quantity: 2,
      titleSnapshot: "Book C",
    });
    // A publish that failed: the row keeps its placeholder id and shows as failed.
    await sql`update public.channel_listings set status = 'error' where id = ${pendingId}`;
    const mug = await createProductWithSku({
      workspaceId: ws,
      title: "Mug",
      itemType: "stocked",
      priceMinor: 900,
      sku: "MAS-MUG",
    });
    await sql`insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed)
              values (${ws}, ${account}, ${mug.skuId}, 'MUG-LIVE', 'active', true)`;

    const gone = await createProductWithSku({
      workspaceId: ws,
      title: "Removed in Mastore",
      itemType: "stocked",
      priceMinor: 900,
      sku: "MAS-GONE",
    });
    await sql`update public.skus set deleted_at = now() where id = ${gone.skuId}`;
    const row = await getChannelAccount(account);
    if (!row) throw new Error("no account");
    const out = await importPage(row, [
      remote("BOOK-NEW", "MAS-BOOKC", "Book C"),
      remote("MUG-COPY", "MAS-MUG", "Mug (second listing)"),
      remote("LAMP-1", "LAMP-1", "Desk lamp"),
      remote("GONE-1", "MAS-GONE", "Removed in Mastore"),
    ]);

    expect(out).toMatchObject({ seen: 4, created: 1, linked: 1, skipped: 2 });
    const [b] = await sql<
      { external_listing_id: string }[]
    >`select external_listing_id from public.channel_listings where id = ${pendingId}`;
    expect(b?.external_listing_id).toBe("BOOK-NEW");
    const mugRows =
      await sql`select external_listing_id from public.channel_listings where channel_account_id = ${account} and sku_id = ${mug.skuId}`;
    expect(mugRows.map((r) => r.external_listing_id)).toEqual(["MUG-LIVE"]);
    const lamp =
      await sql`select 1 from public.channel_listings where channel_account_id = ${account} and external_listing_id = 'LAMP-1'`;
    expect(lamp).toHaveLength(1);
  });
  it("a publish still in flight is left to finish, not imported as a product made on the marketplace", async () => {
    const lamp = await createProductWithSku({
      workspaceId: ws,
      title: "Floor lamp",
      itemType: "stocked",
      priceMinor: 4000,
      sku: "MAS-FLOOR",
    });
    const pendingId = await createPendingListing({
      workspaceId: ws,
      channelAccountId: account,
      skuId: lamp.skuId,
      priceMinor: 4000,
      quantity: 1,
      titleSnapshot: "Floor lamp",
    });
    const row = await getChannelAccount(account);
    if (!row) throw new Error("no account");
    const out = await importPage(row, [remote("FLOOR-NEW", "MAS-FLOOR", "Floor lamp")]);
    expect(out).toMatchObject({ created: 0, linked: 0, skipped: 1 });
    const [l] = await sql<{ external_listing_id: string; status: string }[]>`
      select external_listing_id, status from public.channel_listings where id = ${pendingId}`;
    expect(l?.status).toBe("pending");
    expect(l?.external_listing_id.startsWith("pending:")).toBe(true);
  });

  it("a listing still in the marketplace's review shows as waiting from the first import", async () => {
    const row = await getChannelAccount(account);
    if (!row) throw new Error("no account");
    await importPage(row, [{ ...remote("PEND-1", "PEND-1", "Test Mug"), review: { state: "processing" } }]);
    const [l] = await sql<{ status: string; review: { state: string } | null }[]>`
      select status, channel_payload->'review' as review from public.channel_listings
      where channel_account_id = ${account} and external_listing_id = 'PEND-1'`;
    expect(l?.status).toBe("active");
    expect(l?.review?.state).toBe("processing");
  });
});
