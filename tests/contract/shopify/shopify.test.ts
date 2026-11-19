import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { ShopifyConnector } from "@/connectors/shopify";
import { queryHmacValid, verifiedShop } from "@/connectors/shopify/auth";
import { listingId, normaliseShop, splitListingId } from "@/connectors/shopify/config";
import { parseJson } from "@/connectors/shopify/webhooks";
import type { WorkspaceId } from "@/domain/channels/types";
import { inboundKey } from "@/domain/ledger/idempotency";

/**
 * Shopify against recorded shapes from Shopify's reference pages and webhook samples. No request
 * leaves the test: fetch is replaced, GraphQL calls are answered by operation name, and every call is
 * kept so the test can read what was sent.
 */

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  /** The GraphQL operation name, when the call was a GraphQL one. */
  op?: string;
  variables?: Record<string, unknown>;
}
type Route = (req: Recorded) => Response;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const data = (d: unknown) => json({ data: d });

/** Routes are keyed by GraphQL operation name ("Shop", "Set"), or "POST /admin/oauth/access_token" for REST. */
function fakeFetch(routes: Record<string, Route | Route[]>) {
  const calls: Recorded[] = [];
  const used = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers as Record<string, string>) ?? {})) headers[k.toLowerCase()] = v;
    const text = typeof init?.body === "string" ? init.body : undefined;
    let body: unknown = text;
    let op: string | undefined;
    let variables: Record<string, unknown> | undefined;
    if (text && headers["content-type"] === "application/json") {
      const parsed = JSON.parse(text) as { query: string; variables: Record<string, unknown> };
      body = parsed;
      op = /^\s*(?:query|mutation)\s+(\w+)/.exec(parsed.query)?.[1];
      variables = parsed.variables;
    }
    const rec: Recorded = { url, method, headers, body, ...(op ? { op } : {}), ...(variables ? { variables } : {}) };
    calls.push(rec);
    const key = op ?? `${method} ${new URL(url).pathname}`;
    const r = routes[key];
    if (!r) return json({ errors: [{ message: `no route for ${key}` }] }, 599);
    if (Array.isArray(r)) {
      const n = used.get(key) ?? 0;
      used.set(key, n + 1);
      return (r[Math.min(n, r.length - 1)] as Route)(rec);
    }
    return r(rec);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const KEY = "shopify-client-id";
const SECRET = "shopify-client-secret";
const SHOP = "mug-shop.myshopify.com";
const NOW = new Date("2026-11-18T10:00:00.000Z");
const HOOK_URL = "https://mastorehq.com/api/webhooks/shopify";

function connector(routes: Record<string, Route | Route[]>) {
  const f = fakeFetch(routes);
  const c = new ShopifyConnector({
    apiKey: KEY,
    apiSecret: SECRET,
    webhookUrl: HOOK_URL,
    fetch: f.fetch,
    now: () => NOW,
    uuid: () => "idem-1",
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws" as WorkspaceId,
  channelAccountId: "acct",
  externalAccountId: SHOP,
  marketplace: "SHOPIFY",
  credentials: { accessToken: "shpat_tok", scopes: [], extra: { shop: SHOP, locationId: "77" } },
  settings: {},
};

const ref = (productId: string, variantId: string): ListingRef => ({
  channelListingId: "cl",
  externalListingId: `${productId}_${variantId}`,
  externalIds: { productId, variantId },
});

function signQuery(params: Record<string, string>, secret = SECRET): Record<string, string> {
  const message = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return { ...params, hmac: createHmac("sha256", secret).update(message).digest("hex") };
}

function hookHeaders(topic: string, body: string, opts: { secret?: string; eventId?: string } = {}) {
  return {
    "x-shopify-topic": topic,
    "x-shopify-shop-domain": SHOP,
    "x-shopify-event-id": opts.eventId ?? "evt-1",
    "x-shopify-webhook-id": "delivery-1",
    "x-shopify-hmac-sha256": createHmac("sha256", opts.secret ?? SECRET)
      .update(body, "utf8")
      .digest("base64"),
  };
}

/** A variant node as the catalogue queries return it. */
function variantNode(over: { tracked?: boolean; available?: number | null; variants?: number; status?: string } = {}) {
  return {
    id: "gid://shopify/ProductVariant/1001",
    title: "Default Title",
    sku: "MUG-BLUE",
    price: "12.50",
    selectedOptions: [{ name: "Title", value: "Default Title" }],
    inventoryItem: {
      id: "gid://shopify/InventoryItem/5001",
      tracked: over.tracked ?? true,
      inventoryLevel:
        over.available === null
          ? null
          : { id: "lvl", quantities: [{ name: "available", quantity: over.available ?? 4 }] },
    },
    product: {
      id: "gid://shopify/Product/2001",
      title: "Blue Mug",
      status: over.status ?? "ACTIVE",
      createdAt: "2026-11-18T09:58:00Z",
      variantsCount: { count: over.variants ?? 1 },
    },
  };
}

describe("Shopify: installing and signing in", () => {
  it("reads the store from what a seller is likely to paste, and nothing else", () => {
    expect(normaliseShop("Mug-Shop")).toBe(SHOP);
    expect(normaliseShop("https://mug-shop.myshopify.com/admin/products")).toBe(SHOP);
    expect(normaliseShop("admin.shopify.com/store/mug-shop/orders")).toBe(SHOP);
    expect(normaliseShop("mugshop.co.uk")).toBeNull();
    expect(normaliseShop("evil.com/.myshopify.com")).toBeNull();
    expect(normaliseShop("")).toBeNull();
  });

  it("sends the seller to their own store's authorize page with our scopes and state", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({ state: "st", redirectUri: "https://mastorehq.com/cb", shop: "mug-shop" });
    expect(url?.origin).toBe(`https://${SHOP}`);
    expect(url?.pathname).toBe("/admin/oauth/authorize");
    expect(url?.searchParams.get("client_id")).toBe(KEY);
    expect(url?.searchParams.get("state")).toBe("st");
    expect(url?.searchParams.get("scope")).toContain("write_inventory");
    expect(c.buildAuthorizeUrl({ state: "st", redirectUri: "x" })).toBeNull();
  });

  it("believes a callback only when Shopify signed the whole query, for a myshopify.com store", () => {
    const params = signQuery({ code: "c1", shop: SHOP, state: "st", timestamp: "1700000000" });
    expect(queryHmacValid(params, SECRET)).toBe(true);
    expect(verifiedShop(params, SECRET)).toBe(SHOP);
    expect(verifiedShop({ ...params, shop: "other.myshopify.com" }, SECRET)).toBeNull();
    expect(verifiedShop(signQuery({ code: "c1", shop: SHOP }, "wrong"), SECRET)).toBeNull();
    // Signed, but not the exact form Shopify sends.
    expect(verifiedShop(signQuery({ code: "c1", shop: "MUG-SHOP.myshopify.com" }), SECRET)).toBeNull();
  });

  it("exchanges the code for an expiring offline token and keeps the store and its primary location", async () => {
    const { c, calls } = connector({
      "POST /admin/oauth/access_token": () =>
        json({
          access_token: "shpat_new",
          scope: "write_products,write_inventory,read_orders,read_locations",
          expires_in: 3600,
          refresh_token: "shprt_1",
          refresh_token_expires_in: 7776000,
        }),
      Primary: () => data({ location: { id: "gid://shopify/Location/77" } }),
    });
    const params = signQuery({ code: "c1", shop: SHOP, state: "st", timestamp: "1" });
    const r = await c.exchangeAuthCode({ code: "c1", redirectUri: "x", params });
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.accessToken).toBe("shpat_new");
    expect(r.value.refreshToken).toBe("shprt_1");
    expect(r.value.expiresAt).toBe("2026-11-18T11:00:00.000Z");
    expect(r.value.extra).toMatchObject({ shop: SHOP, locationId: "77" });
    const form = new URLSearchParams(String(calls[0]?.body));
    expect(form.get("expiring")).toBe("1");
    expect(form.get("client_secret")).toBe(SECRET);
    expect(calls[1]?.headers["x-shopify-access-token"]).toBe("shpat_new");
  });

  it("refuses an unsigned callback without calling Shopify, and an install missing permissions", async () => {
    const { c, calls } = connector({});
    const r = await c.exchangeAuthCode({ code: "c1", redirectUri: "x", params: { code: "c1", shop: SHOP } });
    expect(r).toMatchObject({ kind: "terminal", code: "shopify.install.unverified" });
    expect(calls).toHaveLength(0);

    const { c: c2 } = connector({
      "POST /admin/oauth/access_token": () => json({ access_token: "t", scope: "read_products", expires_in: 3600 }),
    });
    const r2 = await c2.exchangeAuthCode({
      code: "c1",
      redirectUri: "x",
      params: signQuery({ code: "c1", shop: SHOP }),
    });
    expect(r2).toMatchObject({ kind: "terminal", code: "shopify.install.scopes" });
  });

  it("renews the token with the refresh token and keeps the new refresh token", async () => {
    const { c, calls } = connector({
      "POST /admin/oauth/access_token": () =>
        json({ access_token: "shpat_2", expires_in: 3600, refresh_token: "shprt_2", scope: "write_products" }),
    });
    const r = await c.refreshCredentials({
      accessToken: "old",
      refreshToken: "shprt_1",
      expiresAt: "2026-11-18T09:59:00.000Z",
      scopes: [],
      extra: { shop: SHOP, locationId: "77", refreshExpiresAt: "x" },
    });
    expect(r).toMatchObject({ kind: "ok", value: { accessToken: "shpat_2", refreshToken: "shprt_2" } });
    if (r.kind === "ok") expect(r.value.extra).toMatchObject({ shop: SHOP, locationId: "77" });
    expect(new URLSearchParams(String(calls[0]?.body)).get("grant_type")).toBe("refresh_token");
  });

  it("reads a refused refresh as the sign-in being lost", async () => {
    const { c } = connector({ "POST /admin/oauth/access_token": () => json({ error: "invalid_grant" }, 400) });
    const r = await c.refreshCredentials({
      accessToken: "old",
      refreshToken: "shprt_1",
      scopes: [],
      extra: { shop: SHOP },
    });
    expect(r.kind).toBe("auth_revoked");
  });

  it("names the store, and refuses one that does not sell in pounds", async () => {
    const bundle = { accessToken: "t", scopes: [], extra: { shop: SHOP } };
    const { c } = connector({ Shop: () => data({ shop: { name: "Mug Shop", currencyCode: "GBP" } }) });
    expect(await c.identify(bundle)).toEqual({
      kind: "ok",
      value: { externalAccountId: SHOP, displayName: "Mug Shop", marketplace: "SHOPIFY" },
    });
    const { c: usd } = connector({ Shop: () => data({ shop: { name: "Mug Shop", currencyCode: "USD" } }) });
    expect(await usd.identify(bundle)).toMatchObject({ kind: "terminal", code: "shopify.currency" });
  });
});

describe("Shopify: webhooks", () => {
  it("accepts a delivery signed with the app secret and names the store, the order and a stable event id", async () => {
    const { c } = connector({});
    const body = fixture("orders-create.json");
    const v = await c.verifyWebhook({ headers: hookHeaders("orders/create", body), rawBody: body, url: HOOK_URL });
    expect(v).toEqual({
      valid: true,
      externalEventId: "shopify:orders/create:evt-1",
      topic: "orders/create",
      externalAccountId: SHOP,
      externalOrderId: "820982911946154508",
    });
  });

  it("rejects a delivery signed with any other secret, or with the body changed", async () => {
    const { c } = connector({});
    const body = fixture("orders-create.json");
    const forged = await c.verifyWebhook({
      headers: hookHeaders("orders/create", body, { secret: "other" }),
      rawBody: body,
      url: HOOK_URL,
    });
    expect(forged.valid).toBe(false);
    const altered = await c.verifyWebhook({
      headers: hookHeaders("orders/create", body),
      rawBody: body.replace('"quantity": 2', '"quantity": 1'),
      url: HOOK_URL,
    });
    expect(altered.valid).toBe(false);
  });

  it("keeps ids past 2^53 whole, and leaves numbers inside text alone", () => {
    const parsed = parseJson(fixture("orders-create.json")) as { id: unknown; line_items: { id: unknown }[] };
    expect(parsed.id).toBe("820982911946154508");
    expect(parsed.line_items[0]?.id).toBe("866550311766439020");
    // A buyer's note that looks like an id must not be rewritten (it would break the JSON).
    const note = '{"id": 820982911946154508, "note": "ref: 1234567890123456}, ok", "n": [9007199254740993, 5]}';
    expect(parseJson(note)).toEqual({
      id: "820982911946154508",
      note: "ref: 1234567890123456}, ok",
      n: ["9007199254740993", 5],
    });
    expect(parseJson('{"q": "say \\"1234567890123456789\\"", "price": 12.5}')).toEqual({
      q: 'say "1234567890123456789"',
      price: 12.5,
    });
  });

  it("turns a new order into sales for product lines only, at the price paid", async () => {
    const { c } = connector({});
    const out = await c.parseInbound(c.parseBody(fixture("orders-create.json")), "orders/create");
    expect(out).toEqual([
      {
        type: "sale",
        externalOrderId: "820982911946154508",
        externalLineId: "866550311766439020",
        externalListingId: "788032119674292922_642667041472713922",
        quantity: 2,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: "2026-11-17T14:15:00.000Z",
      },
    ]);
  });

  it("skips orders a marketplace tool copied in, and leaves another app's order for the API to place", async () => {
    const { c } = connector({});
    const base = JSON.parse(fixture("orders-create.json"));
    expect(await c.parseInbound({ ...base, source_name: "amazon" }, "orders/create")).toEqual([]);
    expect(await c.parseInbound({ ...base, source_name: "5912345" }, "orders/create")).toEqual([]);
  });

  it("gives back restocked cancellations and returns at once, and nothing for a refund that was not restocked", async () => {
    const { c } = connector({});
    const out = await c.parseInbound(c.parseBody(fixture("refunds-create.json")), "refunds/create");
    expect(out).toEqual([
      {
        type: "cancellation",
        externalOrderId: "820982911946154508",
        externalLineId: "866550311766439020",
        quantity: 1,
        occurredAt: "2026-11-18T15:00:00.000Z",
      },
      {
        type: "cancellation",
        externalOrderId: "820982911946154508",
        externalLineId: "866550311766439021",
        quantity: 1,
        occurredAt: "2026-11-18T15:00:00.000Z",
      },
    ]);
  });

  it("follows a product edit for its details only, and reads the app's removal as the sign-in being lost", async () => {
    const { c } = connector({});
    const out = await c.parseInbound(
      { id: 2001, updated_at: "2026-11-18T09:00:00Z", variants: [{ id: 1001 }, { id: 1002 }] },
      "products/update",
    );
    expect(out).toEqual([
      {
        type: "listing_changed",
        externalListingId: "2001_1001",
        occurredAt: "2026-11-18T09:00:00.000Z",
        detailsOnly: true,
      },
      {
        type: "listing_changed",
        externalListingId: "2001_1002",
        occurredAt: "2026-11-18T09:00:00.000Z",
        detailsOnly: true,
      },
    ]);
    expect(await c.parseInbound({ id: 1 }, "app/uninstalled")).toEqual([
      { type: "auth_revoked", occurredAt: NOW.toISOString() },
    ]);
  });

  it("subscribes only topics not already pointed at Mastore, and never to stock events", async () => {
    const { c, calls } = connector({
      Subs: () => data({ webhookSubscriptions: { nodes: [{ id: "w1", topic: "ORDERS_CREATE", uri: HOOK_URL }] } }),
      Sub: () => data({ webhookSubscriptionCreate: { userErrors: [] } }),
    });
    expect(await c.subscribeSellerEvents(account)).toEqual({ kind: "ok", value: undefined });
    const topics = calls.filter((x) => x.op === "Sub").map((x) => x.variables?.topic);
    expect(topics).toEqual(["ORDERS_CANCELLED", "REFUNDS_CREATE", "PRODUCTS_UPDATE", "APP_UNINSTALLED"]);
    expect(topics).not.toContain("INVENTORY_LEVELS_UPDATE");
  });
});

describe("Shopify: order poll", () => {
  it("reads orders changed since a time, counts a restocked cancel, and skips marketplace copies", async () => {
    const { c, calls } = connector({ Orders: () => new Response(fixture("orders-page.json"), { status: 200 }) });
    const r = await c.pullOrders(account, "2026-11-17T00:00:00Z");
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.nextCursor).toBeUndefined();
    expect(r.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "7001",
        externalLineId: "8001",
        externalListingId: "2001_1001",
        quantity: 1,
        unitPrice: { amountMinor: 1800, currency: "GBP" },
        occurredAt: "2026-11-17T12:00:00.000Z",
      },
      {
        type: "cancellation",
        externalOrderId: "7001",
        externalLineId: "8001",
        quantity: 1,
        occurredAt: "2026-11-18T08:00:00.000Z",
      },
    ]);
    expect(calls[0]?.variables?.q).toBe("updated_at:>='2026-11-17T00:00:00.000Z'");
  });
});

describe("Shopify: catalogue", () => {
  it("imports each variant as a listing with its stock at Mastore's location", async () => {
    const { c, calls } = connector({ Listings: () => new Response(fixture("product-variants-page.json")) });
    const r = await c.listRemoteListings(account);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.nextCursor).toBe("eyJsYXN0X2lkIjo0NTU2MzE2NzI2fQ==");
    expect(r.value.items.map((l) => [l.externalListingId, l.title, l.quantity, l.price.amountMinor, l.status])).toEqual(
      [
        ["2001_1001", "Organic Tee - Blue / Large", 7, 1800, "active"],
        // Untracked: sells without limit, so it imports as one.
        ["2002_1002", "Fig Candle", 1, 999, "draft"],
        // Tracked but not stocked here.
        ["2003_1003", "Old Mug", 0, 400, "ended"],
      ],
    );
    expect(r.value.items[2]?.sku).toBeUndefined();
    expect(calls[0]?.variables?.loc).toBe("gid://shopify/Location/77");
  });

  it("sets stock naming the quantity it replaces, under an idempotency key", async () => {
    const { c, calls } = connector({
      Variant: () => data({ productVariant: variantNode({ available: 4 }) }),
      Set: () => data({ inventorySetQuantities: { userErrors: [] } }),
    });
    expect(await c.pushStock(account, ref("2001", "1001"), 9)).toEqual({ kind: "ok", value: undefined });
    const set = calls.find((x) => x.op === "Set");
    expect(set?.variables).toMatchObject({
      key: "idem-1",
      input: {
        name: "available",
        quantities: [
          {
            inventoryItemId: "gid://shopify/InventoryItem/5001",
            locationId: "gid://shopify/Location/77",
            quantity: 9,
            changeFromQuantity: 4,
          },
        ],
      },
    });
  });

  it("reads again and retries once when a sale moved the stock in between", async () => {
    const stale = data({
      inventorySetQuantities: { userErrors: [{ code: "CHANGE_FROM_QUANTITY_STALE", message: "stale" }] },
    });
    const { c, calls } = connector({
      Variant: [
        () => data({ productVariant: variantNode({ available: 4 }) }),
        () => data({ productVariant: variantNode({ available: 3 }) }),
      ],
      Set: [() => stale, () => data({ inventorySetQuantities: { userErrors: [] } })],
    });
    expect(await c.pushStock(account, ref("2001", "1001"), 9)).toEqual({ kind: "ok", value: undefined });
    const sets = calls.filter((x) => x.op === "Set");
    expect(sets).toHaveLength(2);
    expect(sets[1]?.variables).toMatchObject({ input: { quantities: [{ changeFromQuantity: 3 }] } });
  });

  it("turns tracking on for an untracked variant, and stocks one not yet at the location", async () => {
    const { c, calls } = connector({
      Variant: () => data({ productVariant: variantNode({ tracked: false, available: null }) }),
      Track: () => data({ inventoryItemUpdate: { userErrors: [] } }),
      Stock: () => data({ inventoryActivate: { userErrors: [] } }),
    });
    expect(await c.pushStock(account, ref("2001", "1001"), 5)).toEqual({ kind: "ok", value: undefined });
    expect(calls.map((x) => x.op)).toEqual(["Variant", "Track", "Stock"]);
    expect(calls[2]?.variables).toMatchObject({ qty: 5, loc: "gid://shopify/Location/77" });
  });

  it("changes title and description only on a product with one variant", async () => {
    const single = connector({
      Variant: () => data({ productVariant: variantNode({ variants: 1 }) }),
      Update: () => data({ productUpdate: { userErrors: [] } }),
      Price: () => data({ productVariantsBulkUpdate: { userErrors: [] } }),
    });
    await single.c.updateListing(account, ref("2001", "1001"), {
      title: "New",
      description: "A\n\nB & C",
      priceMinor: 1500,
    });
    expect(single.calls.find((x) => x.op === "Update")?.variables).toEqual({
      product: { id: "gid://shopify/Product/2001", title: "New", descriptionHtml: "<p>A</p><p>B &amp; C</p>" },
    });
    expect(single.calls.find((x) => x.op === "Price")?.variables).toMatchObject({
      variants: [{ id: "gid://shopify/ProductVariant/1001", price: "15.00" }],
    });

    const several = connector({
      Variant: () => data({ productVariant: variantNode({ variants: 3 }) }),
      Price: () => data({ productVariantsBulkUpdate: { userErrors: [] } }),
    });
    await several.c.updateListing(account, ref("2001", "1001"), { title: "New", priceMinor: 1500 });
    expect(several.calls.map((x) => x.op)).toEqual(["Variant", "Price"]);
  });

  it("creates one tracked, stocked product and publishes it to the Online Store", async () => {
    const { c, calls } = connector({
      BySku: () => data({ productVariants: { nodes: [] } }),
      Create: () =>
        data({
          productSet: {
            product: {
              id: "gid://shopify/Product/3001",
              variants: {
                nodes: [
                  {
                    id: "gid://shopify/ProductVariant/4001",
                    inventoryItem: { id: "gid://shopify/InventoryItem/6001" },
                  },
                ],
              },
            },
            userErrors: [],
          },
        }),
      Pubs: () => data({ publications: { nodes: [{ id: "gid://shopify/Publication/1", name: "Online Store" }] } }),
      Publish: () => data({ publishablePublish: { userErrors: [] } }),
    });
    const r = await c.createListing(account, {
      sku: "MUG-RED",
      title: "Red Mug",
      description: "Hand thrown.",
      priceMinor: 1450,
      quantity: 6,
      photoUrls: ["https://cdn.example.com/a.jpg"],
      brand: "Clayworks",
      attributes: { barcode: "5012-3456 78900" },
    });
    expect(r).toEqual({
      kind: "ok",
      value: {
        externalListingId: "3001_4001",
        externalIds: { productId: "3001", variantId: "4001", inventoryItemId: "6001", sku: "MUG-RED" },
      },
    });
    const input = calls.find((x) => x.op === "Create")?.variables?.input as Record<string, unknown>;
    expect(input).toMatchObject({ title: "Red Mug", status: "ACTIVE", vendor: "Clayworks" });
    expect((input.variants as Record<string, unknown>[])[0]).toMatchObject({
      price: "14.50",
      sku: "MUG-RED",
      barcodes: [{ value: "5012345678900" }],
      inventoryItem: { tracked: true },
      inventoryQuantities: [{ locationId: "gid://shopify/Location/77", name: "available", quantity: 6 }],
    });
    expect(calls.find((x) => x.op === "Publish")?.variables).toEqual({
      id: "gid://shopify/Product/3001",
      pub: "gid://shopify/Publication/1",
    });
  });

  it("reuses a product it made moments ago with the same SKU, and refuses a clash with any other", async () => {
    const recent = connector({ BySku: () => data({ productVariants: { nodes: [variantNode()] } }) });
    const draft = { sku: "MUG-BLUE", title: "Blue Mug", priceMinor: 1250, quantity: 1 };
    expect(await recent.c.createListing(account, draft)).toMatchObject({
      kind: "ok",
      value: { externalListingId: "2001_1001" },
    });
    expect(recent.calls.some((x) => x.op === "Create")).toBe(false);
    expect(await recent.c.createListing(account, { ...draft, title: "Other Mug" })).toMatchObject({
      kind: "terminal",
      code: "shopify.sku_exists",
    });
  });

  it("delists by zeroing stock and archiving a single-variant product", async () => {
    const { c, calls } = connector({
      Variant: () => data({ productVariant: variantNode({ available: 2 }) }),
      Set: () => data({ inventorySetQuantities: { userErrors: [] } }),
      Update: () => data({ productUpdate: { userErrors: [] } }),
    });
    expect(await c.delist(account, ref("2001", "1001"))).toEqual({ kind: "ok", value: undefined });
    expect(calls.find((x) => x.op === "Update")?.variables).toEqual({
      product: { id: "gid://shopify/Product/2001", status: "ARCHIVED" },
    });
  });

  it("maps Shopify's failures to what the job runner should do", async () => {
    const run = async (res: () => Response) => {
      const { c } = connector({ Variant: res });
      return (await c.pushStock(account, ref("2001", "1001"), 1)).kind;
    };
    expect(await run(() => json({}, 429))).toBe("rate_limited");
    expect(await run(() => json({}, 401))).toBe("auth_revoked");
    expect(await run(() => json({}, 503))).toBe("retryable");
    expect(await run(() => json({}, 402))).toBe("terminal");
    expect(
      await run(() =>
        json({
          errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
          extensions: {
            cost: { requestedQueryCost: 200, throttleStatus: { currentlyAvailable: 50, restoreRate: 100 } },
          },
        }),
      ),
    ).toBe("rate_limited");
  });
});

describe("Shopify: ids the stock ledger can key on", () => {
  it("joins product and variant without a colon, and splits them back", () => {
    const id = listingId("gid://shopify/Product/788032119674292922", "gid://shopify/ProductVariant/642667041472713922");
    expect(id).toBe("788032119674292922_642667041472713922");
    expect(splitListingId(id)).toEqual({ productId: "788032119674292922", variantId: "642667041472713922" });
    expect(() =>
      inboundKey({
        channel: "shopify",
        externalAccountId: SHOP,
        resource: "listing",
        resourceId: id,
        action: "baseline",
      }),
    ).not.toThrow();
  });
});
