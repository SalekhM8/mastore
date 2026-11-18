import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { bundleFromKeys, KeysPayload, resetStoreCache, WooCommerceConnector } from "@/connectors/woocommerce";
import { listingId, normaliseStore, splitListingId, storeKey } from "@/connectors/woocommerce/config";
import { secretFor } from "@/connectors/woocommerce/webhooks";
import type { WorkspaceId } from "@/domain/channels/types";
import { inboundKey } from "@/domain/ledger/idempotency";
import { wooKeysToken } from "@/lib/woocommerce-connect";

/**
 * WooCommerce against shapes from the REST API v3 reference and its webhook payloads. No request
 * leaves the test: fetch and DNS are replaced, and every call is kept so the test can read what was sent.
 */

interface Recorded {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}
type Route = (req: Recorded) => Response;

function fakeFetch(routes: Record<string, Route | Route[]>) {
  const calls: Recorded[] = [];
  const used = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw);
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers as Record<string, string>) ?? {})) headers[k.toLowerCase()] = v;
    const rec: Recorded = {
      url,
      method,
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(rec);
    // Routes name the REST path after /wc/v3, or a whole path for the site's front door.
    const rest = url.searchParams.get("rest_route") ?? url.pathname;
    const path = rest.replace(/^.*\/wc\/v3/, "");
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => {
        const [m, p] = k.split(" ");
        return m === method && (p === path || p === url.pathname);
      });
    if (!key) return new Response(JSON.stringify({ code: "no_route", message: `${method} ${path}` }), { status: 599 });
    const r = routes[key];
    if (Array.isArray(r)) {
      const n = used.get(key) ?? 0;
      used.set(key, n + 1);
      return (r[Math.min(n, r.length - 1)] as Route)(rec);
    }
    return (r as Route)(rec);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const STORE = "https://shop.example.co.uk";
const SIGNING = "woo-signing-key-for-tests";
const NOW = new Date("2026-11-18T10:00:00.000Z");
const HOOK_URL = "https://mastorehq.com/api/webhooks/woocommerce";

function connector(routes: Record<string, Route | Route[]>, opts: { addresses?: string[] } = {}) {
  const f = fakeFetch(routes);
  const c = new WooCommerceConnector({
    appName: "Mastore",
    keysCallbackUrl: "https://mastorehq.com/api/connect/woocommerce/keys",
    webhookUrl: HOOK_URL,
    webhookSigningKey: SIGNING,
    fetch: f.fetch,
    now: () => NOW,
    resolve: async () => opts.addresses ?? ["203.0.113.10"],
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws" as WorkspaceId,
  channelAccountId: "acct",
  externalAccountId: storeKey(STORE),
  marketplace: "WOOCOMMERCE",
  credentials: {
    accessToken: "ck_abc",
    scopes: ["read_write"],
    extra: { store: STORE, consumerSecret: "cs_def", settled: "1" },
  },
  settings: {},
};

const ref = (productId: string, variationId = "0"): ListingRef => ({
  channelListingId: "cl",
  externalListingId: `${productId}_${variationId}`,
  externalIds: { productId, variationId },
});

function hookHeaders(topic: string, body: string, opts: { secret?: string; source?: string } = {}) {
  const source = opts.source ?? `${STORE}/`;
  return {
    "x-wc-webhook-topic": topic,
    "x-wc-webhook-source": source,
    "x-wc-webhook-id": "12",
    "x-wc-webhook-delivery-id": "345",
    "x-wc-webhook-signature": createHmac(
      "sha256",
      opts.secret ?? secretFor({ webhookSigningKey: SIGNING } as never, storeKey(STORE)),
    )
      .update(body, "utf8")
      .digest("base64"),
  };
}

const order = (over: Record<string, unknown> = {}) => ({
  id: 727,
  status: "processing",
  currency: "GBP",
  created_via: "checkout",
  date_created_gmt: "2026-11-18T09:00:00",
  date_modified_gmt: "2026-11-18T09:05:00",
  billing: { first_name: "Jon", email: "jon@example.com" },
  line_items: [
    { id: 315, product_id: 93, variation_id: 0, quantity: 2, price: 12.5, sku: "MUG-BLUE" },
    { id: 316, product_id: 22, variation_id: 23, quantity: 1, price: "18.00" },
    { id: 317, product_id: 0, variation_id: 0, quantity: 1, price: 5 },
  ],
  ...over,
});

beforeEach(() => resetStoreCache());

describe("WooCommerce: connecting a store", () => {
  it("accepts a public HTTPS store address and nothing aimed inside a network", () => {
    expect(normaliseStore("shop.example.co.uk")).toBe(STORE);
    expect(normaliseStore("https://Shop.Example.co.uk/wp-admin/admin.php?page=wc")).toBe(STORE);
    expect(normaliseStore("https://example.co.uk/shop/")).toBe("https://example.co.uk/shop");
    expect(normaliseStore("http://shop.example.co.uk")).toBeNull();
    expect(normaliseStore("https://10.0.0.1")).toBeNull();
    expect(normaliseStore("https://shop.example.co.uk:8443")).toBeNull();
    expect(normaliseStore("https://user:pw@shop.example.co.uk")).toBeNull();
    expect(normaliseStore("https://wordpress.local")).toBeNull();
    expect(normaliseStore("localhost")).toBeNull();
  });

  it("sends the seller to their site's approval page with our state in both places", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({
      state: "st",
      redirectUri: "https://mastorehq.com/cb",
      shop: "shop.example.co.uk",
    });
    expect(url?.origin).toBe(STORE);
    expect(url?.pathname).toBe("/wc-auth/v1/authorize");
    expect(url?.searchParams.get("scope")).toBe("read_write");
    expect(url?.searchParams.get("user_id")).toBe("st");
    expect(new URL(url?.searchParams.get("return_url") ?? "").searchParams.get("state")).toBe("st");
    expect(url?.searchParams.get("callback_url")).toBe("https://mastorehq.com/api/connect/woocommerce/keys");
  });

  it("reads the site's key POST and parks it under a token only the starting browser can work out", () => {
    const keys = KeysPayload.parse({
      key_id: 1,
      user_id: "st",
      consumer_key: "ck_abc",
      consumer_secret: "cs_def",
      key_permissions: "read_write",
    });
    expect(bundleFromKeys(keys, STORE)).toEqual({
      accessToken: "ck_abc",
      scopes: ["read_write"],
      extra: { consumerSecret: "cs_def", store: STORE, keyId: "1" },
    });
    expect(KeysPayload.safeParse({ ...keys, consumer_key: "not-a-key" }).success).toBe(false);
    expect(wooKeysToken("s", "nonce-1")).toBe(wooKeysToken("s", "nonce-1"));
    expect(wooKeysToken("s", "nonce-1")).not.toBe(wooKeysToken("s", "nonce-2"));
  });

  it("settles the store on the address WordPress calls itself, never on a different host", async () => {
    const bundle = { accessToken: "ck_abc", scopes: ["read_write"], extra: { store: STORE, consumerSecret: "cs_def" } };
    const { c } = connector({
      "GET /wp-json/": () => json({ name: "Mug &amp; Co", home: "https://www.shop.example.co.uk" }),
    });
    const r = await c.refreshCredentials(bundle);
    expect(r).toMatchObject({
      kind: "ok",
      value: { extra: { store: "https://www.shop.example.co.uk", settled: "1" } },
    });

    resetStoreCache();
    const { c: other } = connector({
      "GET /wp-json/": () => json({ name: "x", home: "https://attacker.example.net" }),
    });
    const r2 = await other.refreshCredentials(bundle);
    expect(r2).toMatchObject({ kind: "ok", value: { extra: { store: STORE } } });
  });

  it("refuses a read-only key, and a store that does not sell in pounds", async () => {
    const { c } = connector({});
    const ro = await c.refreshCredentials({
      accessToken: "ck_a",
      scopes: ["read"],
      extra: { store: STORE, consumerSecret: "cs_b" },
    });
    expect(ro).toMatchObject({ kind: "terminal", code: "woocommerce.read_only" });

    const { c: eur } = connector({ "GET /settings/general/woocommerce_currency": () => json({ value: "EUR" }) });
    expect(await eur.identify(account.credentials)).toMatchObject({ kind: "terminal", code: "woocommerce.currency" });

    const { c: gbp, calls } = connector({ "GET /settings/general/woocommerce_currency": () => json({ value: "GBP" }) });
    expect(await gbp.identify(account.credentials)).toEqual({
      kind: "ok",
      value: { externalAccountId: "shop.example.co.uk", displayName: "shop.example.co.uk", marketplace: "WOOCOMMERCE" },
    });
    expect(calls[0]?.headers.authorization).toBe(`Basic ${Buffer.from("ck_abc:cs_def").toString("base64")}`);
  });

  it("never calls a store whose address resolves inside a private network", async () => {
    const { c, calls } = connector({}, { addresses: ["192.168.1.5"] });
    const r = await c.identify(account.credentials);
    expect(r).toMatchObject({ kind: "terminal", code: "woocommerce.address" });
    expect(calls).toHaveLength(0);
  });

  it("falls back to keys in the query when the host strips the Authorization header, and remembers", async () => {
    const { c, calls } = connector({
      "GET /settings/general/woocommerce_currency": [
        () => json({ code: "woocommerce_rest_authentication_error", message: "Consumer key is missing." }, 401),
        () => json({ value: "GBP" }),
      ],
    });
    expect((await c.identify(account.credentials)).kind).toBe("ok");
    expect(calls[1]?.url.searchParams.get("consumer_key")).toBe("ck_abc");
    expect(calls[1]?.headers.authorization).toBeUndefined();
    await c.healthCheck(account);
    expect(calls[2]?.url.searchParams.get("consumer_key")).toBe("ck_abc");
  });

  it("uses ?rest_route= on a site without pretty permalinks", async () => {
    const { c, calls } = connector({
      "GET /settings/general/woocommerce_currency": [
        () => new Response("<html>Not found</html>", { status: 404 }),
        () => json({ value: "GBP" }),
      ],
    });
    expect((await c.identify(account.credentials)).kind).toBe("ok");
    expect(calls[1]?.url.searchParams.get("rest_route")).toBe("/wc/v3/settings/general/woocommerce_currency");
  });
});

describe("WooCommerce: webhooks", () => {
  it("accepts a delivery signed with the store's own secret and names the store and a stable event id", async () => {
    const { c } = connector({});
    const body = JSON.stringify(order());
    const v = await c.verifyWebhook({ headers: hookHeaders("order.created", body), rawBody: body, url: HOOK_URL });
    expect(v).toEqual({
      valid: true,
      externalEventId: "woocommerce:shop.example.co.uk:12:345",
      topic: "order.created",
      externalAccountId: "shop.example.co.uk",
    });
  });

  it("rejects a delivery signed for another store, or with a changed body", async () => {
    const { c } = connector({});
    const body = JSON.stringify(order());
    const wrong = await c.verifyWebhook({
      headers: hookHeaders("order.created", body, { secret: "guess" }),
      rawBody: body,
      url: HOOK_URL,
    });
    expect(wrong.valid).toBe(false);
    // Signed with this store's secret, but claiming to come from another store.
    const moved = await c.verifyWebhook({
      headers: { ...hookHeaders("order.created", body), "x-wc-webhook-source": "https://other.example.com/" },
      rawBody: body,
      url: HOOK_URL,
    });
    expect(moved.valid).toBe(false);
    const altered = await c.verifyWebhook({
      headers: hookHeaders("order.created", body),
      rawBody: body.replace('"quantity":2', '"quantity":1'),
      url: HOOK_URL,
    });
    expect(altered.valid).toBe(false);
  });

  it("turns a paid order into sales for lines that name a product, at the price paid", async () => {
    const { c } = connector({});
    expect(await c.parseInbound(order(), "order.created")).toEqual([
      {
        type: "sale",
        externalOrderId: "727",
        externalLineId: "315",
        externalListingId: "93_0",
        quantity: 2,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: "2026-11-18T09:00:00.000Z",
      },
      {
        type: "sale",
        externalOrderId: "727",
        externalLineId: "316",
        externalListingId: "22_23",
        quantity: 1,
        unitPrice: { amountMinor: 1800, currency: "GBP" },
        occurredAt: "2026-11-18T09:00:00.000Z",
      },
    ]);
  });

  it("gives the units back when the order is cancelled, and counts nothing for an unpaid or failed order", async () => {
    const { c } = connector({});
    const out = await c.parseInbound(order({ status: "cancelled" }), "order.updated");
    expect(out.map((e) => [e.type, "externalLineId" in e ? e.externalLineId : ""])).toEqual([
      ["cancellation", "315"],
      ["cancellation", "316"],
    ]);
    expect(out[0]?.occurredAt).toBe("2026-11-18T09:05:00.000Z");
    expect(await c.parseInbound(order({ status: "pending" }), "order.created")).toEqual([]);
    expect(await c.parseInbound(order({ status: "failed" }), "order.updated")).toEqual([]);
  });

  it("skips orders a marketplace tool copied in", async () => {
    const { c } = connector({});
    expect(await c.parseInbound(order({ created_via: "codisto-ebay" }), "order.created")).toEqual([]);
    expect(await c.parseInbound(order({ created_via: "amazon" }), "order.created")).toEqual([]);
  });

  it("follows a product edit for its details only, for each variation of a variable product", async () => {
    const { c } = connector({});
    const at = NOW.toISOString();
    expect(await c.parseInbound({ id: 93, type: "simple" }, "product.updated")).toEqual([
      { type: "listing_changed", externalListingId: "93_0", occurredAt: at, detailsOnly: true },
    ]);
    expect(await c.parseInbound({ id: 22, type: "variable", variations: [23, 24] }, "product.updated")).toEqual([
      { type: "listing_changed", externalListingId: "22_23", occurredAt: at, detailsOnly: true },
      { type: "listing_changed", externalListingId: "22_24", occurredAt: at, detailsOnly: true },
    ]);
    expect(await c.parseInbound({ id: 23, parent_id: 22 }, "product.updated")).toEqual([
      { type: "listing_changed", externalListingId: "22_23", occurredAt: at, detailsOnly: true },
    ]);
  });

  it("creates its webhooks with the store's secret, and turns back on one WooCommerce disabled", async () => {
    const { c, calls } = connector({
      "GET /webhooks": () =>
        json([
          { id: 1, topic: "order.created", delivery_url: HOOK_URL, status: "active" },
          { id: 2, topic: "order.updated", delivery_url: HOOK_URL, status: "disabled" },
          { id: 3, topic: "product.updated", delivery_url: "https://someone-else.example.com", status: "active" },
        ]),
      "PUT /webhooks/2": () => json({ id: 2 }),
      "POST /webhooks": () => json({ id: 4 }),
    });
    expect(await c.subscribeSellerEvents(account)).toEqual({ kind: "ok", value: undefined });
    const secret = secretFor({ webhookSigningKey: SIGNING } as never, "shop.example.co.uk");
    expect(calls.find((x) => x.method === "PUT")?.body).toEqual({ status: "active", secret });
    expect(calls.find((x) => x.method === "POST")?.body).toEqual({
      name: "Mastore product.updated",
      topic: "product.updated",
      delivery_url: HOOK_URL,
      secret,
      status: "active",
    });
  });

  it("removes only its own webhooks", async () => {
    const { c, calls } = connector({
      "GET /webhooks": () =>
        json([
          { id: 1, topic: "order.created", delivery_url: HOOK_URL, status: "active" },
          { id: 3, topic: "order.created", delivery_url: "https://someone-else.example.com", status: "active" },
        ]),
      "DELETE /webhooks/1": () => json({ id: 1 }),
    });
    expect(await c.unsubscribeSellerEvents(account)).toEqual({ kind: "ok", value: undefined });
    expect(calls.filter((x) => x.method === "DELETE").map((x) => x.url.pathname)).toEqual([
      "/wp-json/wc/v3/webhooks/1",
    ]);
  });
});

describe("WooCommerce: order poll", () => {
  it("asks for orders changed since a time in GMT, oldest first, and pages by WooCommerce's page count", async () => {
    const { c, calls } = connector({
      "GET /orders": () => json([order()], 200, { "x-wp-totalpages": "3" }),
    });
    const r = await c.pullOrders(account, "2026-11-17T00:00:00.000Z", "2");
    expect(r).toMatchObject({ kind: "ok", value: { nextCursor: "3" } });
    const q = calls[0]?.url.searchParams;
    expect(q?.get("modified_after")).toBe("2026-11-17T00:00:00");
    expect(q?.get("dates_are_gmt")).toBe("true");
    expect(q?.get("orderby")).toBe("modified");
    expect(q?.get("order")).toBe("asc");
    expect(q?.get("page")).toBe("2");
  });

  it("reads an order that has gone as having nothing to count", async () => {
    const { c } = connector({ "GET /orders/9": () => json({ code: "woocommerce_rest_shop_order_invalid_id" }, 404) });
    expect(await c.pullOrder(account, "9")).toEqual({ kind: "ok", value: [] });
  });
});

describe("WooCommerce: catalogue", () => {
  const simple = {
    id: 93,
    name: "Blue Mug &amp; Saucer",
    type: "simple",
    status: "publish",
    sku: "MUG-BLUE",
    price: "12.50",
    manage_stock: true,
    stock_quantity: 4,
    stock_status: "instock",
    images: [{ src: "https://shop.example.co.uk/a.jpg" }],
  };
  const variable = {
    id: 22,
    name: "Tee",
    type: "variable",
    status: "publish",
    manage_stock: true,
    stock_quantity: 9,
    images: [],
  };
  const variations = [
    {
      id: 23,
      sku: "TEE-S",
      price: "18",
      manage_stock: "parent",
      stock_status: "instock",
      attributes: [{ option: "Small" }],
    },
    {
      id: 24,
      sku: "TEE-M",
      price: "18",
      manage_stock: false,
      stock_status: "outofstock",
      attributes: [{ option: "Medium" }],
    },
  ];

  it("imports simple products and each variation, skipping grouped and external products", async () => {
    const { c } = connector({
      "GET /products": () =>
        json(
          [simple, variable, { id: 50, type: "grouped", name: "Bundle" }, { id: 51, type: "external", name: "Ad" }],
          200,
          {
            "x-wp-totalpages": "1",
          },
        ),
      "GET /products/22/variations": () => json(variations),
    });
    const r = await c.listRemoteListings(account);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.nextCursor).toBeUndefined();
    expect(r.value.items.map((l) => [l.externalListingId, l.title, l.quantity, l.price.amountMinor, l.status])).toEqual(
      [
        ["93_0", "Blue Mug & Saucer", 4, 1250, "active"],
        // Left to its product's count.
        ["22_23", "Tee - Small", 9, 1800, "active"],
        // Not counted, and marked out of stock.
        ["22_24", "Tee - Medium", 0, 1800, "active"],
      ],
    );
  });

  it("sets stock by turning Manage stock on, at the variation's own address", async () => {
    const { c, calls } = connector({
      "PUT /products/22/variations/23": () => json({ id: 23, manage_stock: true, stock_quantity: 6 }),
    });
    expect(await c.pushStock(account, ref("22", "23"), 6)).toEqual({ kind: "ok", value: undefined });
    expect(calls[0]?.body).toEqual({ manage_stock: true, stock_quantity: 6 });
  });

  it("says plainly when a stock plugin on the site keeps its own count", async () => {
    const { c } = connector({ "PUT /products/93": () => json({ id: 93, manage_stock: true, stock_quantity: 2 }) });
    expect(await c.pushStock(account, ref("93"), 6)).toMatchObject({
      kind: "terminal",
      code: "woocommerce.stock_kept",
    });
  });

  it("changes name and description only for a simple product; price for either", async () => {
    const { c, calls } = connector({
      "PUT /products/93": () => json({ id: 93 }),
      "PUT /products/22/variations/23": () => json({ id: 23 }),
    });
    await c.updateListing(account, ref("93"), { title: " New ", description: "A & B", priceMinor: 1500 });
    expect(calls[0]?.body).toEqual({ name: "New", description: "<p>A &amp; B</p>", regular_price: "15.00" });
    await c.updateListing(account, ref("22", "23"), { title: "New", priceMinor: 1600 });
    expect(calls[1]?.body).toEqual({ regular_price: "16.00" });
  });

  it("creates a published simple product with managed stock after checking the SKU is free", async () => {
    const { c, calls } = connector({
      "GET /products": () => json([]),
      "POST /products": () => json({ ...simple, id: 120, sku: "MUG-RED" }),
    });
    const r = await c.createListing(account, {
      sku: "MUG-RED",
      title: "Red Mug",
      description: "Hand thrown.",
      priceMinor: 1450,
      quantity: 6,
      photoUrls: ["https://cdn.example.com/a.jpg"],
      attributes: { barcode: "5012345678900" },
    });
    expect(r).toEqual({
      kind: "ok",
      value: { externalListingId: "120_0", externalIds: { productId: "120", variationId: "0", sku: "MUG-RED" } },
    });
    expect(calls[0]?.url.searchParams.get("sku")).toBe("MUG-RED");
    expect(calls[1]?.body).toEqual({
      name: "Red Mug",
      type: "simple",
      status: "publish",
      sku: "MUG-RED",
      regular_price: "14.50",
      description: "<p>Hand thrown.</p>",
      manage_stock: true,
      stock_quantity: 6,
      global_unique_id: "5012345678900",
      images: [{ src: "https://cdn.example.com/a.jpg" }],
    });
  });

  it("reuses a product it made moments ago with the same SKU, and refuses a clash with any other", async () => {
    const mine = { ...simple, name: "Blue Mug", date_created_gmt: "2026-11-18T09:58:00" };
    const { c, calls } = connector({ "GET /products": () => json([mine]) });
    const draft = { sku: "MUG-BLUE", title: "Blue Mug", priceMinor: 1250, quantity: 1 };
    expect(await c.createListing(account, draft)).toMatchObject({ kind: "ok", value: { externalListingId: "93_0" } });
    expect(calls.some((x) => x.method === "POST")).toBe(false);
    expect(await c.createListing(account, { ...draft, title: "Other" })).toMatchObject({
      kind: "terminal",
      code: "woocommerce.sku_exists",
    });
  });

  it("delists a simple product by zeroing stock and moving it to draft, and treats a deleted one as done", async () => {
    const { c, calls } = connector({
      "PUT /products/93": [() => json({ id: 93, manage_stock: true, stock_quantity: 0 }), () => json({ id: 93 })],
    });
    expect(await c.delist(account, ref("93"))).toEqual({ kind: "ok", value: undefined });
    expect(calls.map((x) => x.body)).toEqual([{ manage_stock: true, stock_quantity: 0 }, { status: "draft" }]);

    const { c: gone } = connector({
      "PUT /products/94": () => json({ code: "woocommerce_rest_product_invalid_id" }, 404),
    });
    expect(await gone.delist(account, ref("94"))).toEqual({ kind: "ok", value: undefined });
  });

  it("reads live stock for many listings, counting one the store no longer has as 0", async () => {
    const { c, calls } = connector({
      "GET /products": () => json([simple, variable]),
      "GET /products/22/variations": () => json(variations),
    });
    const r = await c.pullListingQuantities(account, [ref("93"), ref("22", "23"), ref("77")]);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect([...r.value]).toEqual([
      ["93_0", 4],
      ["22_23", 9],
      ["77_0", 0],
    ]);
    expect(calls[0]?.url.searchParams.get("include")).toBe("93,22,77");
  });

  it("maps a store's failures to what the job runner should do", async () => {
    const run = async (res: () => Response) => {
      resetStoreCache();
      const { c } = connector({ "PUT /products/93": res });
      return (await c.pushStock(account, ref("93"), 1)).kind;
    };
    expect(await run(() => json({}, 429))).toBe("rate_limited");
    expect(await run(() => json({ code: "woocommerce_rest_cannot_edit" }, 401))).toBe("auth_revoked");
    expect(await run(() => json({}, 503))).toBe("retryable");
    expect(await run(() => new Response("", { status: 301, headers: { location: "https://elsewhere.example" } }))).toBe(
      "terminal",
    );
    // A security plugin's HTML page instead of data.
    expect(await run(() => new Response("<html>Checking your browser</html>", { status: 200 }))).toBe("retryable");
  });
});

describe("WooCommerce: ids the stock ledger can key on", () => {
  it("joins product and variation without a colon, and keys the store without its scheme", () => {
    const id = listingId(22, 23);
    expect(splitListingId(id)).toEqual({ productId: "22", variationId: "23" });
    expect(listingId(93, null)).toBe("93_0");
    expect(storeKey("https://example.co.uk/shop")).toBe("example.co.uk/shop");
    expect(() =>
      inboundKey({
        channel: "woocommerce",
        externalAccountId: storeKey("https://example.co.uk/shop"),
        resource: "listing",
        resourceId: id,
        action: "baseline",
      }),
    ).not.toThrow();
  });
});
