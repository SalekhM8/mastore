import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { searchProductIds } from "@/db/catalogue";
import { upsertConnectedAccount } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { inngest } from "@/jobs/client";
import { setConnector } from "@/jobs/connectors";
import { saveChoice } from "@/jobs/listing-plan";
import {
  endListing,
  OperationError,
  removeProduct,
  restoreProduct,
  setStock,
  startSyncingListing,
  updateProduct,
} from "@/lib/operations/catalogue";
import { applyReview } from "@/lib/operations/review";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** The product and listing fixes from the 21 Oct 2026 UX audit, against real Postgres. */

let userId: string;
let ws: string;
let fake: FakeConnector;
const actor = () => ({ workspaceId: ws, userId });

async function store(name: string): Promise<string> {
  const id = await upsertConnectedAccount({
    workspaceId: ws,
    channel: "storefront",
    externalAccountId: `${name}-${randomUUID().slice(0, 6)}`,
    displayName: name,
    marketplace: "GB",
    bundle: { accessToken: "tok", scopes: [] },
  });
  await sql`update public.channel_accounts set sync_enabled = true, status = 'healthy' where id = ${id}`;
  return id;
}

async function listingOn(accountId: string, skuId: string, managed = true): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity, title_snapshot)
    values (${ws}, ${accountId}, ${skuId}, ${`ext-${randomUUID().slice(0, 8)}`}, 'active', ${managed}, 1, 'Mug') returning id`;
  return row?.id as string;
}

async function product(id: string) {
  const [p] = await sql<
    { item_type: string; description: string; brand: string | null; attributes: Record<string, unknown> }[]
  >`select item_type, description, brand, attributes from public.products where id = ${id}`;
  return p;
}

beforeAll(async () => {
  // No job runner in tests: pushes run inline, as they do when Inngest is away.
  vi.spyOn(inngest, "send").mockRejectedValue(new Error("no job runner in tests"));
  userId = await createUser();
  ws = await createWorkspaceFor(userId);
});
beforeEach(() => {
  fake = new FakeConnector();
  setConnector("storefront", fake);
});
afterAll(async () => {
  setConnector("storefront", null);
  await db().end();
  await sql.end();
});

describe("one-off items with more than 1", () => {
  it("setting stock above 1 makes it stocked, and says so", async () => {
    const f = await createListedProduct(ws, "unique", []);
    const r = await setStock(actor(), f.productId, 3);
    expect(r.madeStocked).toBe(true);
    expect((await product(f.productId))?.item_type).toBe("stocked");
    expect((await setStock(actor(), f.productId, 1)).madeStocked).toBe(false);
  });

  it("the import check does the same", async () => {
    const f = await createListedProduct(ws, "unique", []);
    await listingOn(await store("Shop"), f.skuId, false);
    const r = await applyReview(actor(), [{ productIds: [f.productId], merge: true, stock: 4 }]);
    expect(r.madeStocked).toBe(1);
    expect((await product(f.productId))?.item_type).toBe("stocked");
  });

  it("can be switched on the edit page, but not to one-off while more than 1 are in stock", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    await setStock(actor(), f.productId, 2);
    await expect(updateProduct(actor(), f.productId, { itemType: "unique" })).rejects.toBeInstanceOf(OperationError);
    await setStock(actor(), f.productId, 1);
    await updateProduct(actor(), f.productId, { itemType: "unique" });
    expect((await product(f.productId))?.item_type).toBe("unique");
  });
});

describe("editing", () => {
  it("an empty description keeps the saved one and sends nothing", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    await sql`update public.products set description = 'Hand-thrown mug' where id = ${f.productId}`;
    const r = await updateProduct(actor(), f.productId, { description: "" });
    expect(r.changed).toBe(false);
    expect((await product(f.productId))?.description).toBe("Hand-thrown mug");
  });

  it("removing every photo is refused while live where a photo is required, allowed otherwise", async () => {
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path)
              values (${ws}, ${f.productId}, 0, 'https://img.example/a.jpg')`;
    await expect(updateProduct(actor(), f.productId, { photoUrls: [] })).rejects.toThrow(
      /eBay needs at least one photo/,
    );
    const [n] = await sql<
      { n: number }[]
    >`select count(*)::int as n from public.product_photos where product_id = ${f.productId}`;
    expect(n?.n).toBe(1);

    const g = await createListedProduct(ws, "stocked", []);
    await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path)
              values (${ws}, ${g.productId}, 0, 'https://img.example/b.jpg')`;
    await updateProduct(actor(), g.productId, { photoUrls: [] });
    const [m] = await sql<
      { n: number }[]
    >`select count(*)::int as n from public.product_photos where product_id = ${g.productId}`;
    expect(m?.n).toBe(0);
  });
});

describe("one marketplace at a time", () => {
  it("ending on one marketplace leaves stock and the other marketplace alone, and it can be published again", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    const a = await store("A");
    const b = await store("B");
    const la = await listingOn(a, f.skuId);
    const lb = await listingOn(b, f.skuId);
    await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "import_baseline", delta: 5, key: `base:${f.skuId}` });
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id in (${la}, ${lb})`;

    await expect(endListing(actor(), f.productId, la)).resolves.toMatchObject({ label: "Storefront" });
    const rows = await sql<{ id: string; status: string }[]>`
      select id, status from public.channel_listings where id in (${la}, ${lb})`;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({ [la]: "ended", [lb]: "active" });
    const [st] = await sql<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${f.skuId}`;
    expect(st?.on_hand).toBe(5);
    expect(fake.pushed.filter((p) => p.op === "delist")).toHaveLength(1);

    // Later stock changes skip the ended listing.
    const [before] = await sql<
      { n: number }[]
    >`select count(*)::int as n from public.push_jobs where channel_listing_id = ${la}`;
    await setStock(actor(), f.productId, 6);
    const [after] = await sql<
      { n: number }[]
    >`select count(*)::int as n from public.push_jobs where channel_listing_id = ${la}`;
    expect(after?.n).toBe(before?.n);

    // Publishing there again starts the same row over.
    const { createPendingListing } = await import("@/db/catalogue");
    const again = await createPendingListing({
      workspaceId: ws,
      channelAccountId: a,
      skuId: f.skuId,
      priceMinor: 2500,
      quantity: 6,
      titleSnapshot: "Mug",
    });
    expect(again).toBe(la);
    const [row] = await sql<
      { status: string; managed: boolean; external_listing_id: string; channel_payload: Record<string, unknown> }[]
    >`select status, managed, external_listing_id, channel_payload from public.channel_listings where id = ${la}`;
    expect(row).toMatchObject({ status: "pending", managed: true });
    // The ended listing's id is history, not the new listing: a failed create can't strand the row on it.
    expect(row?.external_listing_id.startsWith("pending:")).toBe(true);
    expect(row?.channel_payload.previous_listing_id).toBeTruthy();
  });

  it("a live listing whose update failed keeps its id when published again, so no duplicate is made", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    const a = await store("C");
    const la = await listingOn(a, f.skuId);
    await sql`update public.channel_listings set status = 'error' where id = ${la}`;
    const [{ external_listing_id: liveId } = { external_listing_id: "" }] = await sql<
      { external_listing_id: string }[]
    >`select external_listing_id from public.channel_listings where id = ${la}`;
    const { createPendingListing } = await import("@/db/catalogue");
    await createPendingListing({
      workspaceId: ws,
      channelAccountId: a,
      skuId: f.skuId,
      priceMinor: 2500,
      quantity: 1,
      titleSnapshot: "Mug",
    });
    const [row] = await sql<
      { external_listing_id: string }[]
    >`select external_listing_id from public.channel_listings where id = ${la}`;
    expect(row?.external_listing_id).toBe(liveId);
  });

  it("a listing that was already on the marketplace can start syncing on its own", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    const a = await store("Imported");
    const l = await listingOn(a, f.skuId, false);
    await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "import_baseline", delta: 2, key: `base:${f.skuId}` });
    const r = await startSyncingListing(actor(), f.productId, l);
    expect(r.quantity).toBe(2);
    const [row] = await sql<{ managed: boolean }[]>`select managed from public.channel_listings where id = ${l}`;
    expect(row?.managed).toBe(true);
    expect(fake.pushed.some((p) => p.op === "stock" && p.value === 2)).toBe(true);
    await expect(startSyncingListing(actor(), f.productId, l)).rejects.toBeInstanceOf(OperationError);
  });
});

describe("removed products", () => {
  it("can be restored, and nothing is relisted", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    await removeProduct(actor(), f.productId);
    await restoreProduct(actor(), f.productId);
    const [p] = await sql<
      { deleted_at: Date | null }[]
    >`select deleted_at from public.products where id = ${f.productId}`;
    expect(p?.deleted_at).toBeNull();
    const [s] = await sql<{ deleted_at: Date | null }[]>`select deleted_at from public.skus where id = ${f.skuId}`;
    expect(s?.deleted_at).toBeNull();
    await expect(restoreProduct(actor(), f.productId)).rejects.toBeInstanceOf(OperationError);
  });

  it("only this workspace's removed products can be restored", async () => {
    const other = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(other, "stocked", []);
    await removeProduct({ workspaceId: other, userId }, f.productId);
    await expect(restoreProduct(actor(), f.productId)).rejects.toBeInstanceOf(OperationError);
  });
});

describe("an answer for one marketplace", () => {
  it("fills the product's empty shared details, and never overwrites one", async () => {
    const f = await createListedProduct(ws, "stocked", []);
    await sql`update public.products set attributes = '{"material":"Stoneware"}' where id = ${f.productId}`;
    await saveChoice(ws, f.productId, randomUUID(), {
      values: { Colour: "Blue", Material: "Porcelain", Brand: "Denby", "Size Type": "Regular" },
    });
    const p = await product(f.productId);
    expect(p?.brand).toBe("Denby");
    expect(p?.attributes).toMatchObject({ colour: "Blue", material: "Stoneware" });
    expect(p?.attributes.size).toBeUndefined();
  });
});

describe("Products search", () => {
  it("finds by title, SKU or barcode, filters by stock and marketplace, and pages", async () => {
    const mine = await createWorkspaceFor(await createUser());
    const a = await createListedProduct(mine, "stocked", ["ebay"]);
    const b = await createListedProduct(mine, "stocked", []);
    await sql`update public.products set title = 'Blue teapot' where id = ${a.productId}`;
    await sql`update public.skus set barcode = '5012345678900' where id = ${b.skuId}`;
    await apply(sql, { workspaceId: mine, skuId: a.skuId, kind: "manual_adjust", delta: 2, key: `s:${a.skuId}` });
    await apply(sql, { workspaceId: mine, skuId: b.skuId, kind: "manual_adjust", delta: 9, key: `s:${b.skuId}` });
    const [acct] = await sql<
      { id: string }[]
    >`select channel_account_id as id from public.channel_listings where id = ${a.listings.ebay as string}`;
    const base = { page: 1, pageSize: 50 };

    expect((await searchProductIds(mine, { ...base, q: "teapot" })).ids).toEqual([a.productId]);
    expect((await searchProductIds(mine, { ...base, q: "50123456" })).ids).toEqual([b.productId]);
    expect((await searchProductIds(mine, { ...base, stock: "low" })).ids).toEqual([a.productId]);
    expect((await searchProductIds(mine, { ...base, stock: "in" })).ids).toEqual([b.productId]);
    expect((await searchProductIds(mine, { ...base, stock: "out" })).ids).toEqual([]);
    expect((await searchProductIds(mine, { ...base, account: { id: acct?.id as string, listed: true } })).ids).toEqual([
      a.productId,
    ]);
    expect((await searchProductIds(mine, { ...base, account: { id: acct?.id as string, listed: false } })).ids).toEqual(
      [b.productId],
    );
    const p1 = await searchProductIds(mine, { page: 1, pageSize: 1 });
    const p2 = await searchProductIds(mine, { page: 2, pageSize: 1 });
    expect(p1.total).toBe(2);
    expect(new Set([...p1.ids, ...p2.ids]).size).toBe(2);
    expect((await searchProductIds(ws, { ...base, q: "teapot" })).ids).toEqual([]);
  });
});
