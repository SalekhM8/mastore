import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manageImportedListings } from "@/db/listings";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** Turning sync on brings imported listings under management, and only the right ones. */

let ws: string;
let otherWs: string;

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
  otherWs = await createWorkspaceFor(await createUser());
});
afterAll(async () => {
  await sql.end();
});

describe("manageImportedListings", () => {
  it("manages active matched listings on the account, with desired quantity from the ledger", async () => {
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const account = f.accounts.ebay as string;
    const listing = f.listings.ebay as string;
    await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "manual_adjust", delta: 3, key: `seed-${f.skuId}` });
    await sql`update public.channel_listings set managed = false, desired_quantity = 0 where id = ${listing}`;
    const [unmatched] = await sql<{ id: string }[]>`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${ws}, ${account}, null, 'no-sku', 'active', false, 0) returning id`;
    const other = await createListedProduct(ws, "stocked", []);
    const [ended] = await sql<{ id: string }[]>`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${ws}, ${account}, ${other.skuId}, 'ended-one', 'ended', false, 0) returning id`;

    expect(await manageImportedListings(otherWs, account)).toBe(0);
    expect(await manageImportedListings(ws, account)).toBe(1);

    const rows = await sql<{ id: string; managed: boolean; desired_quantity: number }[]>`
      select id, managed, desired_quantity from public.channel_listings where id in (${listing}, ${unmatched?.id as string}, ${ended?.id as string})`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[listing]).toMatchObject({ managed: true, desired_quantity: 3 });
    expect(byId[unmatched?.id as string]?.managed).toBe(false);
    expect(byId[ended?.id as string]?.managed).toBe(false);
    expect(await manageImportedListings(ws, account)).toBe(0);
  });
});

describe("listing error recovery", () => {
  it("a successful push or details update after a failure puts the listing back to active", async () => {
    const { recordListingDetails, recordPushApplied, setListingError } = await import("@/db/listings");
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const id = f.listings.ebay as string;
    await setListingError(id, { code: "x" });
    await recordListingDetails(id, { priceMinor: 200 });
    let [row] = await sql<{ status: string }[]>`select status from public.channel_listings where id = ${id}`;
    expect(row?.status).toBe("active");
    await setListingError(id, { code: "x" });
    await recordPushApplied({ listingId: id, ledgerSeq: 0, quantity: 1, kind: "stock" });
    [row] = await sql<{ status: string }[]>`select status from public.channel_listings where id = ${id}`;
    expect(row?.status).toBe("active");
    await recordPushApplied({ listingId: id, ledgerSeq: 0, quantity: 0, kind: "delist" });
    [row] = await sql<{ status: string }[]>`select status from public.channel_listings where id = ${id}`;
    expect(row?.status).toBe("ended");
  });
});
