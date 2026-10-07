import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { upsertConnectedAccount } from "@/db/channel-accounts";
import { setConnector } from "@/jobs/connectors";
import { discoverNewListings, importOneListing } from "@/jobs/import";
import { processInbound } from "@/jobs/inbound";
import { createUser, createWorkspaceFor, sql } from "./setup";

/** Listings created on a marketplace after connecting reach Mastore without the seller importing. */

let ws: string;
let fake: FakeConnector;

async function account(syncOn: boolean) {
  const id = await upsertConnectedAccount({
    workspaceId: ws,
    channel: "storefront",
    externalAccountId: `disc-${randomUUID().slice(0, 8)}`,
    displayName: "Fake store",
    marketplace: "GB",
    bundle: { accessToken: "tok", scopes: [] },
  });
  await sql`update public.channel_accounts set sync_enabled = ${syncOn}, status = 'healthy' where id = ${id}`;
  const [row] = await sql`select * from public.channel_accounts where id = ${id}`;
  return row as never;
}

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
});
beforeEach(() => {
  fake = new FakeConnector();
  setConnector("storefront", fake);
});
afterAll(async () => {
  setConnector("storefront", null);
  await sql.end();
});

describe("new-listing discovery", () => {
  it("imports only listings Mastore has not seen, and manages them when sync is on", async () => {
    const row = await account(true);
    fake.seedRemote("d-1", 2);
    expect(await discoverNewListings(row, 1)).toEqual({ added: 1, seen: 1 });
    fake.seedRemote("d-2", 4);
    expect(await discoverNewListings(row, 1)).toEqual({ added: 1, seen: 2 });
    expect(await discoverNewListings(row, 1)).toEqual({ added: 0, seen: 2 });
    const listings = await sql<{ external_listing_id: string; managed: boolean }[]>`
      select external_listing_id, managed from public.channel_listings where channel_account_id = ${(row as { id: string }).id} order by external_listing_id`;
    expect(listings).toEqual([
      { external_listing_id: "d-1", managed: true },
      { external_listing_id: "d-2", managed: true },
    ]);
  });

  it("leaves new listings unmanaged when sync is off", async () => {
    const row = await account(false);
    fake.seedRemote("d-3", 1);
    await discoverNewListings(row, 1);
    const [l] = await sql`select managed from public.channel_listings where external_listing_id = 'd-3'`;
    expect(l?.managed).toBe(false);
  });

  it("a channel announcing an unknown listing imports just that listing", async () => {
    const row = await account(true);
    fake.seedRemote("d-4", 3);
    const r = await processInbound(
      row,
      [{ type: "listing_changed", externalListingId: "d-4", occurredAt: new Date().toISOString() }],
      "webhook",
    );
    expect(r.applied).toBe(1);
    const [l] = await sql`select managed, sku_id from public.channel_listings where external_listing_id = 'd-4'`;
    expect(l?.managed).toBe(true);
    const [s] = await sql`select on_hand from public.sku_stock where sku_id = ${l?.sku_id as string}`;
    expect(s?.on_hand).toBe(3);
    expect(await importOneListing(row, "missing")).toEqual({ skipped: "terminal" });
  });
});
