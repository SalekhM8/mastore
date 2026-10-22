import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as endPOST } from "@/app/api/app/v1/products/[id]/listings/[listingId]/end/route";
import { POST as followPOST } from "@/app/api/app/v1/products/[id]/listings/[listingId]/follow/route";
import { POST as ownPOST } from "@/app/api/app/v1/products/[id]/listings/[listingId]/own/route";
import { POST as retryPOST } from "@/app/api/app/v1/products/[id]/listings/[listingId]/retry/route";
import { POST as syncPOST } from "@/app/api/app/v1/products/[id]/listings/[listingId]/start-syncing/route";
import { POST as removePOST } from "@/app/api/app/v1/products/[id]/remove/route";
import { POST as restorePOST } from "@/app/api/app/v1/products/[id]/restore/route";
import { GET as productGET } from "@/app/api/app/v1/products/[id]/route";
import { POST as stockPOST } from "@/app/api/app/v1/products/[id]/stock/route";
import { GET as removedGET } from "@/app/api/app/v1/products/removed/route";
import { GET as productsGET } from "@/app/api/app/v1/products/route";
import type { ProductResponse, ProductsResponse, RemovedResponse } from "@/contract/app-v1";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

const billing = vi.hoisted(() => ({ configured: false }));
vi.mock("@/lib/stripe", () => ({ billingConfigured: () => billing.configured }));

// A token is "user:<id>" (tests/db/app-api.test.ts covers the token check itself).
vi.mock("@supabase/supabase-js", () => ({
  isAuthRetryableFetchError: () => false,
  createClient: () => ({
    auth: {
      getClaims: async (token: string) =>
        token.startsWith("user:")
          ? { data: { claims: { sub: token.slice(5), email: null } }, error: null }
          : { data: null, error: new Error("invalid JWT") },
    },
  }),
}));

// Jobs are queued for real; nothing is sent to a marketplace here.
const pushes = vi.hoisted(() => ({ requested: [] as string[] }));
vi.mock("@/jobs/push", async (orig) => ({
  ...(await orig<typeof import("@/jobs/push")>()),
  requestPushesOrRun: async (ids: readonly string[]) => {
    pushes.requested.push(...ids);
    return { sent: ids.length, ran: 0 };
  },
}));
vi.mock("@/jobs/enrich", () => ({ enrichProductFromChannels: async () => undefined }));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: () => undefined,
}));

afterAll(async () => {
  await sql.end();
});

beforeEach(() => {
  billing.configured = false;
  pushes.requested = [];
});

function get(user: string, path: string): Request {
  return new Request(`https://mastorehq.com/api/app/v1/${path}`, { headers: { authorization: `Bearer user:${user}` } });
}

function post(user: string, path: string, body?: unknown): Request {
  return new Request(`https://mastorehq.com/api/app/v1/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer user:${user}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const params = <P>(p: P) => ({ params: Promise.resolve(p) });

/** Stock goes in through the ledger, as everywhere (a SKU has no stock row until its first event). */
async function setStock(f: { workspaceId: string; skuId: string }, n: number): Promise<void> {
  await apply(sql, { workspaceId: f.workspaceId, skuId: f.skuId, kind: "restock", delta: n, key: randomUUID() });
}

async function owned() {
  const owner = await createUser();
  const ws = await createWorkspaceFor(owner);
  return { owner, ws };
}

describe("Products list", () => {
  it("searches, filters by stock and marketplace, and loads a batch at a time", async () => {
    const { owner, ws } = await owned();
    const a = await createListedProduct(ws, "stocked", ["ebay"]);
    const b = await createListedProduct(ws, "stocked", ["etsy"]);
    const c = await createListedProduct(ws, "unique", []);
    await setStock(a, 2);
    await setStock(b, 9);
    await sql`update public.products set title = 'Blue teapot', updated_at = now() - interval '3 minutes' where id = ${a.productId}`;
    await sql`update public.products set updated_at = now() - interval '2 minutes' where id = ${b.productId}`;
    await sql`update public.products set updated_at = now() - interval '1 minute' where id = ${c.productId}`;

    const all = (await (await productsGET(get(owner, "products"), params({}))).json()) as ProductsResponse;
    expect(all.total).toBe(3);
    expect(all.items.map((p) => p.id)).toEqual([c.productId, b.productId, a.productId]);
    expect(all.next).toBeNull();
    expect(all.accounts.map((x) => x.channelName).sort()).toEqual(["Etsy", "eBay"]);
    const teapot = all.items.find((p) => p.id === a.productId);
    expect(teapot).toMatchObject({
      title: "Blue teapot",
      onHand: 2,
      priceMinor: 2500,
      stock: { label: "Low stock", tone: "warn" },
      listings: [{ channel: "ebay", channelName: "eBay", words: "live and in sync", dot: "ok", canEnd: true }],
    });
    // A one-off with none left is "Sold", as on the web.
    expect(all.items.find((p) => p.id === c.productId)?.stock).toEqual({ label: "Sold", tone: "bad" });

    const search = (await (await productsGET(get(owner, "products?q=teapot"), params({}))).json()) as ProductsResponse;
    expect(search.items.map((p) => p.id)).toEqual([a.productId]);
    const low = (await (await productsGET(get(owner, "products?stock=low"), params({}))).json()) as ProductsResponse;
    expect(low.items.map((p) => p.id)).toEqual([a.productId]);
    const onEtsy = (await (
      await productsGET(get(owner, `products?market=on:${b.accounts.etsy}`), params({}))
    ).json()) as ProductsResponse;
    expect(onEtsy.items.map((p) => p.id)).toEqual([b.productId]);
    const notOnEtsy = (await (
      await productsGET(get(owner, `products?market=off:${b.accounts.etsy}`), params({}))
    ).json()) as ProductsResponse;
    expect(notOnEtsy.items.map((p) => p.id)).toEqual([c.productId, a.productId]);

    const first = (await (await productsGET(get(owner, "products?limit=2"), params({}))).json()) as ProductsResponse;
    expect(first.items).toHaveLength(2);
    expect(first.next).toBe(2);
    const rest = (await (
      await productsGET(get(owner, "products?limit=2&offset=2"), params({}))
    ).json()) as ProductsResponse;
    expect(rest.items.map((p) => p.id)).toEqual([a.productId]);
    expect(rest.next).toBeNull();
  });

  it("never shows another workspace's products, and ignores its marketplace in the filter", async () => {
    const { owner } = await owned();
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", ["ebay"]);
    const list = (await (
      await productsGET(get(owner, `products?market=on:${theirs.accounts.ebay}`), params({}))
    ).json()) as ProductsResponse;
    expect(list.total).toBe(0);
    expect(list.accounts).toEqual([]);
  });

  it("is refused for a locked workspace", async () => {
    billing.configured = true;
    const { owner, ws } = await owned();
    await sql`
      update public.workspaces set billing_status = 'trialing', trial_ends_at = now() - interval '1 day',
        stripe_subscription_id = null, feature_flags = '{}'::jsonb where id = ${ws}`;
    const res = await productsGET(get(owner, "products"), params({}));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("locked");
  });
});

describe("Product", () => {
  it("shows Listed on as the web does: hold-back, what each shows, failures and listings to start syncing", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["amazon", "ebay", "etsy", "depop"]);
    await setStock(f, 5);
    await sql`update public.channel_listings set pushed_quantity = 5 where id = ${f.listings.ebay}`;
    await sql`update public.channel_listings set status = 'error', last_error = ${sql.json({ messageForSeller: "Etsy needs a category." })} where id = ${f.listings.etsy}`;
    await sql`update public.channel_listings set managed = false where id = ${f.listings.depop}`;
    await sql`insert into public.product_photos (workspace_id, product_id, storage_path, position) values
      (${ws}, ${f.productId}, 'https://example.com/2.jpg', 2), (${ws}, ${f.productId}, 'https://example.com/1.jpg', 1)`;

    const res = await productGET(get(owner, `products/${f.productId}`), params({ id: f.productId }));
    expect(res.status).toBe(200);
    const p = (await res.json()) as ProductResponse;
    expect(p).toMatchObject({ onHand: 5, priceMinor: 2500, itemType: "stocked", itemTypeLabel: "Stocked item" });
    expect(p.photos).toEqual(["https://example.com/1.jpg", "https://example.com/2.jpg"]);
    expect(p.added).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    const by = (ch: string) => p.listedOn.find((l) => l.channel === ch);
    expect(by("amazon")).toMatchObject({
      badge: { label: "Live", tone: "ok" },
      holdBack: "Shows 4: 1 held back on Amazon so the last unit can't sell twice.",
      shows: null,
      titleFixed: true,
      canEnd: true,
      canChangeOwn: true,
    });
    expect(by("ebay")).toMatchObject({ shows: 5, holdBack: null, titleFixed: false });
    expect(by("etsy")).toMatchObject({
      badge: { label: "Failed", tone: "bad" },
      failure: "Etsy needs a category.",
      canRetry: true,
      canEnd: true,
      canChangeOwn: false,
    });
    expect(by("depop")).toMatchObject({
      managed: false,
      badge: { label: "Not synced by Mastore", tone: "muted" },
      notSynced: "Already on Depop before Mastore. Syncing it sets its stock to 5 and keeps it in step from then on.",
      canEnd: false,
      own: [],
    });
  });

  it("is not found for another workspace's product, a removed one, or a malformed id", async () => {
    const { owner } = await owned();
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", []);
    for (const id of [theirs.productId, "not-an-id", randomUUID()]) {
      const res = await productGET(get(owner, `products/${id}`), params({ id }));
      expect(res.status).toBe(404);
      expect((await res.json()).error.code).toBe("not_found");
    }
  });
});

describe("Product actions", () => {
  it("a member sets stock: the ledger records it and every live listing gets an update", async () => {
    const { ws } = await owned();
    const member = await createUser();
    await sql`insert into public.workspace_members (workspace_id, user_id, role) values (${ws}, ${member}, 'member')`;
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);

    const res = await stockPOST(
      post(member, `products/${f.productId}/stock`, { quantity: 7 }),
      params({ id: f.productId }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).notice).toBe("Stock set to 7. 2 marketplace updates sent.");
    const [stock] = await sql<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${f.skuId}`;
    expect(stock.on_hand).toBe(7);
    expect(pushes.requested).toHaveLength(2);

    const again = await stockPOST(
      post(member, `products/${f.productId}/stock`, { quantity: 7 }),
      params({ id: f.productId }),
    );
    expect((await again.json()).notice).toBe("Stock already at that number.");
  });

  it("refuses a bad quantity, and another workspace's product, with words the seller can act on", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", []);
    for (const quantity of [-1, 1.5, "3", 100001]) {
      const res = await stockPOST(
        post(owner, `products/${f.productId}/stock`, { quantity }),
        params({ id: f.productId }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toBe("Enter a whole number from 0 to 100,000.");
    }
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", ["ebay"]);
    const res = await stockPOST(
      post(owner, `products/${theirs.productId}/stock`, { quantity: 0 }),
      params({ id: theirs.productId }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("That product was not found.");
    const stock = await sql`select 1 from public.sku_stock where sku_id = ${theirs.skuId}`;
    expect(stock).toHaveLength(0);
    // Someone else's listing, under one's own product, is not found either.
    const end = await endPOST(
      post(owner, `products/${f.productId}/listings/${theirs.listings.ebay}/end`, { confirm: true }),
      params({ id: f.productId, listingId: theirs.listings.ebay }),
    );
    expect((await end.json()).error.message).toBe("That listing was not found.");
  });

  it("ends one listing only after confirming, and queues its delist", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    const ids = { id: f.productId, listingId: f.listings.ebay };
    const unconfirmed = await endPOST(
      post(owner, `products/${f.productId}/listings/${f.listings.ebay}/end`, {}),
      params(ids),
    );
    expect(unconfirmed.status).toBe(400);
    const res = await endPOST(
      post(owner, `products/${f.productId}/listings/${f.listings.ebay}/end`, { confirm: true }),
      params(ids),
    );
    expect((await res.json()).notice).toBe(
      "Ending on eBay. Your stock and other marketplaces are unchanged. You can publish to eBay again later.",
    );
    const jobs = await sql<{ channel_listing_id: string; kind: string }[]>`
      select channel_listing_id, kind from public.push_jobs where workspace_id = ${ws} and status = 'queued'`;
    expect(jobs).toEqual([{ channel_listing_id: f.listings.ebay, kind: "delist" }]);
  });

  it("try again, start syncing, own price and title, and following the product again", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy", "depop"]);
    await sql`update public.channel_listings set status = 'error' where id = ${f.listings.etsy}`;
    await sql`update public.channel_listings set managed = false where id = ${f.listings.depop}`;
    const at = (ch: string) => ({ id: f.productId, listingId: f.listings[ch] });
    const path = (ch: string, what: string) => `products/${f.productId}/listings/${f.listings[ch]}/${what}`;

    const retry = await retryPOST(post(owner, path("etsy", "retry")), params(at("etsy")));
    expect((await retry.json()).notice).toBe("Etsy: sending the current stock again. The row below updates by itself.");
    const notFailed = await retryPOST(post(owner, path("ebay", "retry")), params(at("ebay")));
    expect((await notFailed.json()).error.message).toBe("eBay: this listing has not failed.");

    const sync = await syncPOST(post(owner, path("depop", "start-syncing")), params(at("depop")));
    expect((await sync.json()).notice).toBe("Mastore now keeps Depop in sync. It is being set to 0 in stock.");

    const own = await ownPOST(
      post(owner, path("ebay", "own"), { priceMinor: 2999, title: "Teapot, blue" }),
      params(at("ebay")),
    );
    expect((await own.json()).notice).toBe(
      "eBay only: price set to £29.99, title changed. Your product and other marketplaces are unchanged.",
    );
    const [l] = await sql<
      { own_fields: string[] }[]
    >`select own_fields from public.channel_listings where id = ${f.listings.ebay}`;
    expect(l.own_fields.sort()).toEqual(["price", "title"]);
    const badPrice = await ownPOST(post(owner, path("ebay", "own"), { priceMinor: 0 }), params(at("ebay")));
    expect((await badPrice.json()).error.message).toBe("Enter a price above £0.");

    const follow = await followPOST(post(owner, path("ebay", "follow"), { field: "price" }), params(at("ebay")));
    expect((await follow.json()).notice).toBe("eBay now uses the product's price.");
    const bad = await followPOST(post(owner, path("ebay", "follow"), { field: "stock" }), params(at("ebay")));
    expect(bad.status).toBe(400);
  });

  it("removes after confirming, lists it under Removed, and restores it", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay"]);
    const id = { id: f.productId };
    expect((await removePOST(post(owner, `products/${f.productId}/remove`, {}), params(id))).status).toBe(400);
    const res = await removePOST(post(owner, `products/${f.productId}/remove`, { confirm: true }), params(id));
    expect((await res.json()).notice).toMatch(
      / removed\. 1 listing being ended\. You can restore it from Removed for 30 days\.$/,
    );
    expect((await productGET(get(owner, `products/${f.productId}`), params(id))).status).toBe(404);

    const removed = (await (await removedGET(get(owner, "products/removed"), params({}))).json()) as RemovedResponse;
    expect(removed.items.map((r) => r.id)).toEqual([f.productId]);
    expect(removed.items[0].removed).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);

    const restored = await restorePOST(post(owner, `products/${f.productId}/restore`), params(id));
    expect((await restored.json()).notice).toMatch(/ restored\. It is not listed anywhere yet/);
    expect((await productGET(get(owner, `products/${f.productId}`), params(id))).status).toBe(200);
    const again = await restorePOST(post(owner, `products/${f.productId}/restore`), params(id));
    expect((await again.json()).error.message).toBe("That removed product was not found.");
  });

  it("refuses another workspace's listing on every listing action, and its removed product on restore", async () => {
    const { owner, ws } = await owned();
    const mine = await createListedProduct(ws, "stocked", ["ebay"]);
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", ["ebay"]);
    await sql`update public.channel_listings set status = 'error', managed = false where id = ${theirs.listings.ebay}`;
    const listingId = theirs.listings.ebay;
    const at = { id: mine.productId, listingId };
    const path = (what: string) => `products/${mine.productId}/listings/${listingId}/${what}`;
    const calls: [string, (r: Request, p: ReturnType<typeof params<typeof at>>) => Promise<Response>, unknown][] = [
      ["retry", retryPOST, undefined],
      ["start-syncing", syncPOST, undefined],
      ["own", ownPOST, { priceMinor: 100 }],
      ["follow", followPOST, { field: "price" }],
      ["end", endPOST, { confirm: true }],
    ];
    for (const [what, handler, b] of calls) {
      const res = await handler(post(owner, path(what), b), params(at));
      expect(res.status, what).toBe(400);
      expect((await res.json()).error.message, what).toBe("That listing was not found.");
    }
    const [l] = await sql<{ status: string; managed: boolean; own_fields: string[] | null }[]>`
      select status, managed, own_fields from public.channel_listings where id = ${listingId}`;
    expect(l).toEqual({ status: "error", managed: false, own_fields: [] });
    expect(pushes.requested).toEqual([]);

    // Their product, removed: not restorable from here.
    await removePOST(
      post(other.owner, `products/${theirs.productId}/remove`, { confirm: true }),
      params({ id: theirs.productId }),
    );
    const res = await restorePOST(
      post(owner, `products/${theirs.productId}/restore`),
      params({ id: theirs.productId }),
    );
    expect((await res.json()).error.message).toBe("That removed product was not found.");
    const removed = (await (await removedGET(get(owner, "products/removed"), params({}))).json()) as RemovedResponse;
    expect(removed.items).toEqual([]);
  });

  it("a one-off set to more than 1 becomes stocked, and the app says where to change it", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "unique", []);
    const res = await stockPOST(
      post(owner, `products/${f.productId}/stock`, { quantity: 3 }),
      params({ id: f.productId }),
    );
    expect((await res.json()).notice).toBe(
      "Stock set to 3. 0 marketplace updates sent. It is now a stocked item, because you have more than 1. Change this under Edit details on mastorehq.com.",
    );
  });
});
