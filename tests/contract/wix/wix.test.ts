import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { resetVersionCache, WixConnector } from "@/connectors/wix";
import { installUrl, verifySignedInstance } from "@/connectors/wix/auth";
import { listingId, NO_VARIANT, STORES_APP_ID, splitListingId } from "@/connectors/wix/config";
import type { WorkspaceId } from "@/domain/channels/types";
import { inboundKey } from "@/domain/ledger/idempotency";

/**
 * Wix against recorded shapes from Wix's own reference pages. No request leaves the test: fetch is
 * replaced, and every call the connector makes is kept so the test can read what was sent.
 */

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}
type Route = (req: Recorded) => Response;

function fakeFetch(routes: Record<string, Route | Route[]>) {
  const calls: Recorded[] = [];
  const used = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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
    const u = new URL(url);
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => {
        const [m, prefix] = k.split(" ");
        return m === method && (u.pathname + u.search).startsWith(prefix ?? "");
      });
    if (!key) return new Response(JSON.stringify({ message: `no route for ${method} ${u.pathname}` }), { status: 599 });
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const APP_ID = "6fffd282-0000-4000-8000-00000000aaaa";
const SECRET = "app-secret-for-tests";
const INSTANCE = "3af764eb-0000-4000-8000-00000000bbbb";
const NOW = new Date("2026-11-16T10:00:00.000Z");
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

const V1 = { "GET /stores/v3/provision/version": () => json({ catalogVersion: "V1_CATALOG" }) };
const V3 = { "GET /stores/v3/provision/version": () => json({ catalogVersion: "V3_CATALOG" }) };

function connector(routes: Record<string, Route | Route[]>, extra: { shareUrlId?: string } = {}) {
  const f = fakeFetch(routes);
  const c = new WixConnector({
    appId: APP_ID,
    appSecret: SECRET,
    webhookPublicKey: PUBLIC_PEM,
    fetch: f.fetch,
    now: () => NOW,
    ...extra,
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws" as WorkspaceId,
  channelAccountId: "acct",
  externalAccountId: INSTANCE,
  marketplace: "WIX",
  credentials: { accessToken: "tok", scopes: [], extra: { instanceId: INSTANCE } },
  settings: {},
};

const ref = (productId: string, variantId = NO_VARIANT): ListingRef => ({
  channelListingId: "cl",
  externalListingId: `${productId}_${variantId}`,
  externalIds: { productId, variantId },
});

function signedInstance(payload: object, secret = SECRET): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${createHmac("sha256", secret).update(data).digest("base64url")}.${data}`;
}

/** A webhook body exactly as Wix builds one: a signed token whose data is JSON text inside JSON text. */
function webhook(eventType: string, data: object, opts: { key?: typeof keys.privateKey; alg?: string } = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: opts.alg ?? "RS256", kid: "k1" })).toString("base64url");
  const claims = Buffer.from(
    JSON.stringify({
      data: JSON.stringify({ eventType, instanceId: INSTANCE, data: JSON.stringify(data) }),
      iat: 1,
      exp: 2,
    }),
  ).toString("base64url");
  const sig = createSign("RSA-SHA256")
    .update(`${header}.${claims}`)
    .sign(opts.key ?? keys.privateKey)
    .toString("base64url");
  return `${header}.${claims}.${sig}`;
}

const order = (over: Record<string, unknown> = {}) => ({
  id: "order-1",
  status: "APPROVED",
  currency: "GBP",
  createdDate: "2026-11-16T09:00:00.000Z",
  updatedDate: "2026-11-16T09:00:05.000Z",
  channelInfo: { type: "WEB" },
  buyerInfo: { email: "buyer@example.com" },
  lineItems: [
    {
      id: "00000000-0000-0000-0000-000000000001",
      quantity: 2,
      catalogReference: { catalogItemId: "prod-1", appId: STORES_APP_ID, options: { variantId: "var-1" } },
      price: { amount: "12.50" },
    },
    {
      id: "00000000-0000-0000-0000-000000000002",
      quantity: 1,
      catalogReference: { catalogItemId: "booking-9", appId: "13d21c63-b5ec-5912-8397-c3a5ddb27a97" },
      price: { amount: "40" },
    },
  ],
  ...over,
});

beforeEach(() => resetVersionCache());

describe("Wix: a product stocked at several locations", () => {
  it("stops with a plain reason when Wix will not say which location the shop sells from", async () => {
    const { c, calls } = connector({
      ...V3,
      "POST /stores/v3/inventory-items/query": () =>
        json({
          inventoryItems: [
            { id: "row-a", productId: "prod-1", variantId: "var-1", locationId: "loc-a", quantity: 3 },
            { id: "row-b", productId: "prod-1", variantId: "var-1", locationId: "loc-b", quantity: 5 },
          ],
          pagingMetadata: {},
        }),
      "POST /stores/v3/locations/query": () => json({ storesLocations: [] }),
    });
    const r = await c.pushStock(account, ref("prod-1", "var-1"), 2);
    expect(r).toMatchObject({ kind: "terminal", code: "wix.stock.location" });
    expect(calls.some((x) => /inventory-items(\/update)?$/.test(x.url) && !x.url.endsWith("/query"))).toBe(false);
  });
});

describe("Wix: installing and signing in", () => {
  it("sends the seller to Wix's installer with our state inside the return address", () => {
    const url = installUrl(
      { appId: APP_ID, appSecret: SECRET, shareUrlId: "share-1" },
      { state: "abc.def", redirectUri: "https://mastorehq.com/connect/storefront/callback" },
    );
    expect(url.origin + url.pathname).toBe("https://www.wix.com/app-installer");
    expect(url.searchParams.get("appId")).toBe(APP_ID);
    expect(url.searchParams.get("shareUrlId")).toBe("share-1");
    const back = new URL(url.searchParams.get("postInstallationUrl") as string);
    expect(back.pathname).toBe("/connect/storefront/callback");
    expect(back.searchParams.get("state")).toBe("abc.def");
  });

  it("believes an instance id only when Wix signed it with the app secret", () => {
    expect(verifySignedInstance(signedInstance({ instanceId: INSTANCE }), SECRET)).toBe(INSTANCE);
    expect(verifySignedInstance(signedInstance({ instanceId: INSTANCE }, "someone-else"), SECRET)).toBeNull();
    expect(verifySignedInstance("not-a-signed-value", SECRET)).toBeNull();
  });

  it("refuses an install whose address names a different site from the signed copy", async () => {
    const { c, calls } = connector({});
    const r = await c.exchangeAuthCode({
      code: "another-instance",
      redirectUri: "x",
      params: { signedInstance: signedInstance({ instanceId: INSTANCE }) },
    });
    expect(r.kind).toBe("terminal");
    expect(calls).toHaveLength(0);
  });

  it("mints a four-hour token from the app's keys and the site's instance id", async () => {
    const { c, calls } = connector({
      "POST /oauth2/token": () => json({ access_token: "tok-1", token_type: "Bearer", expires_in: 14400 }),
    });
    const r = await c.exchangeAuthCode({
      code: INSTANCE,
      redirectUri: "x",
      params: { signedInstance: signedInstance({ instanceId: INSTANCE }) },
    });
    expect(r).toMatchObject({ kind: "ok", value: { accessToken: "tok-1", extra: { instanceId: INSTANCE } } });
    if (r.kind === "ok") expect(r.value.expiresAt).toBe("2026-11-16T14:00:00.000Z");
    expect(calls[0]?.body).toEqual({
      grant_type: "client_credentials",
      client_id: APP_ID,
      client_secret: SECRET,
      instance_id: INSTANCE,
    });
  });

  it("treats a refused token as the site having removed Mastore", async () => {
    const { c } = connector({ "POST /oauth2/token": () => json({ error: "invalid_grant" }, 400) });
    expect((await c.refreshCredentials(account.credentials)).kind).toBe("auth_revoked");
  });

  it("names the site, and refuses one that does not sell in pounds or has no store", async () => {
    const site = (paymentCurrency: string) => ({
      "GET /apps/v1/instance": () =>
        json({ instance: { instanceId: INSTANCE }, site: { siteDisplayName: "Northside Vintage", paymentCurrency } }),
    });
    const ok = connector({ ...site("GBP"), ...V3 });
    expect(await ok.c.identify(account.credentials)).toEqual({
      kind: "ok",
      value: { externalAccountId: INSTANCE, displayName: "Northside Vintage", marketplace: "WIX" },
    });
    // The token goes bare: Wix's examples carry no "Bearer".
    expect(ok.calls[0]?.headers.authorization).toBe("tok");
    const usd = connector({ ...site("USD"), ...V3 });
    expect(await usd.c.identify(account.credentials)).toMatchObject({ kind: "terminal", code: "wix.currency" });
    const bare = connector({
      ...site("GBP"),
      "GET /stores/v3/provision/version": () => json({ catalogVersion: "STORES_NOT_INSTALLED" }),
    });
    expect(await bare.c.identify(account.credentials)).toMatchObject({ kind: "terminal", code: "wix.no_store" });
  });
});

describe("Wix: webhooks", () => {
  const approved = {
    id: "evt-1",
    entityFqdn: "wix.ecom.v1.order",
    slug: "approved",
    eventTime: "2026-11-16T09:00:06.000Z",
    actionEvent: { body: { order: order() } },
  };

  it("accepts a token Wix signed and reads the site and a stable event id from it", async () => {
    const { c } = connector({});
    const body = webhook("wix.ecom.v1.order_approved", approved);
    expect(await c.verifyWebhook({ headers: {}, rawBody: body, url: "" })).toEqual({
      valid: true,
      externalEventId: "wix:evt-1",
      topic: "wix.ecom.v1.order_approved",
      externalAccountId: INSTANCE,
    });
  });

  it("rejects a token signed by anyone else, and one that claims no signature", async () => {
    const { c } = connector({});
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const forged = webhook("wix.ecom.v1.order_approved", approved, { key: other });
    expect((await c.verifyWebhook({ headers: {}, rawBody: forged, url: "" })).valid).toBe(false);
    const none = webhook("wix.ecom.v1.order_approved", approved, { alg: "none" });
    expect((await c.verifyWebhook({ headers: {}, rawBody: none, url: "" })).valid).toBe(false);
    expect((await c.verifyWebhook({ headers: {}, rawBody: "garbage", url: "" })).valid).toBe(false);
  });

  it("turns an approved order into sales for store products only", async () => {
    const { c } = connector({});
    const payload = c.parseBody(webhook("wix.ecom.v1.order_approved", approved));
    expect(await c.parseInbound(payload, "wix.ecom.v1.order_approved")).toEqual([
      {
        type: "sale",
        externalOrderId: "order-1",
        externalLineId: "order-1_00000000-0000-0000-0000-000000000001",
        externalListingId: "prod-1_var-1",
        quantity: 2,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: "2026-11-16T09:00:00.000Z",
      },
    ]);
  });

  it("gives the units back when the order is cancelled", async () => {
    const { c } = connector({});
    const data = {
      id: "evt-2",
      slug: "canceled",
      actionEvent: { body: { order: order({ status: "CANCELED" }), restockAllItems: true } },
    };
    expect(
      await c.parseInbound(c.parseBody(webhook("wix.ecom.v1.order_canceled", data)), "wix.ecom.v1.order_canceled"),
    ).toEqual([
      {
        type: "cancellation",
        externalOrderId: "order-1",
        externalLineId: "order-1_00000000-0000-0000-0000-000000000001",
        quantity: 2,
        occurredAt: "2026-11-16T09:00:05.000Z",
      },
    ]);
  });

  it("gives back only what Wix restocked: nothing when the seller cancelled without restocking", async () => {
    const { c } = connector({});
    const cancelled = async (body: Record<string, unknown>) =>
      c.parseInbound(
        c.parseBody(webhook("wix.ecom.v1.order_canceled", { id: "evt-3", actionEvent: { body } })),
        "wix.ecom.v1.order_canceled",
      );
    expect(await cancelled({ order: order({ status: "CANCELED" }), restockAllItems: false })).toEqual([]);
    // The line's own count wins over the flag (Wix restocked one of the two).
    const partly = order({ status: "CANCELED" });
    partly.lineItems = partly.lineItems.map((l, i) => (i === 0 ? { ...l, restockQuantity: 1 } : l));
    expect(await cancelled({ order: partly, restockAllItems: true })).toMatchObject([
      { type: "cancellation", quantity: 1 },
    ]);
  });

  it("a refund with the items put back on sale gives them back, and the order still counts as sold", async () => {
    const { c } = connector({});
    const refunded = order();
    refunded.lineItems = refunded.lineItems.map((l, i) => (i === 0 ? { ...l, restockQuantity: 1 } : l));
    const out = await c.parseInbound(
      c.parseBody(webhook("wix.ecom.v1.order_approved", { id: "evt-4", actionEvent: { body: { order: refunded } } })),
      "wix.ecom.v1.order_approved",
    );
    expect(out).toMatchObject([
      { type: "sale", quantity: 2, externalLineId: "order-1_00000000-0000-0000-0000-000000000001" },
      { type: "cancellation", quantity: 1, externalLineId: "order-1_00000000-0000-0000-0000-000000000001" },
    ]);
  });

  it("ignores orders Mastore already counted from the marketplace, imported history, and unpaid orders", async () => {
    const { c } = connector({});
    const from = async (over: Record<string, unknown>) =>
      c.parseInbound(
        c.parseBody(webhook("wix.ecom.v1.order_approved", { id: "e", actionEvent: { body: { order: order(over) } } })),
        "wix.ecom.v1.order_approved",
      );
    expect(await from({ channelInfo: { type: "EBAY" } })).toEqual([]);
    expect(await from({ imported: true })).toEqual([]);
    expect(await from({ status: "PENDING" })).toEqual([]);
  });

  it("leaves a sale that names no variant for the order fetch", async () => {
    const { c } = connector({});
    const o = order({
      lineItems: [
        {
          id: "L1",
          quantity: 1,
          catalogReference: { catalogItemId: "prod-2", appId: STORES_APP_ID, options: { options: { Size: "M" } } },
          price: { amount: "5" },
        },
      ],
    });
    const out = await c.parseInbound(
      c.parseBody(webhook("wix.ecom.v1.order_approved", { id: "e", actionEvent: { body: { order: o } } })),
      "wix.ecom.v1.order_approved",
    );
    // No variant named: left for pullOrder, which asks Wix which variant it was.
    expect(out).toEqual([]);
  });

  it("follows a stock change made by hand in Wix, but not an order's drop or Mastore's own update", async () => {
    const { c } = connector({});
    const stock = (reason: string, appId: string) => ({
      id: `evt-${reason}-${appId}`,
      eventTime: "2026-11-16T09:30:00.000Z",
      actionEvent: {
        bodyAsJson: { currentEntity: { productId: "prod-1", variantId: "var-1", quantity: 4 }, reason, appId },
      },
    });
    const topic = "wix.stores.catalog.v3.inventory_item_updated_with_reason";
    const run = async (reason: string, appId: string) =>
      c.parseInbound(c.parseBody(webhook(topic, stock(reason, appId))), topic);
    expect(await run("MANUAL", STORES_APP_ID)).toEqual([
      { type: "listing_changed", externalListingId: "prod-1_var-1", occurredAt: "2026-11-16T09:30:00.000Z" },
    ]);
    // An edit in the Wix dashboard arrives as UNKNOWN from the Stores app (seen on a live store).
    expect(await run("UNKNOWN", STORES_APP_ID)).toHaveLength(1);
    expect(await run("ORDER", STORES_APP_ID)).toEqual([]);
    expect(await run("REVERT_INVENTORY_CHANGE", STORES_APP_ID)).toEqual([]);
    expect(await run("MANUAL", APP_ID)).toEqual([]);
    expect(await run("UNKNOWN", APP_ID)).toEqual([]);
  });

  it("marks every variant ended when the product is deleted on Wix", async () => {
    const { c } = connector({});
    const topic = "wix.stores.catalog.v3.product_deleted";
    const data = {
      id: "evt-del",
      entityId: "prod-1",
      deletedEvent: {
        deletedEntityAsJson: { id: "prod-1", variantsInfo: { variants: [{ id: "var-1" }, { id: "var-2" }] } },
      },
    };
    const out = await c.parseInbound(c.parseBody(webhook(topic, data)), topic);
    expect(out.map((o) => (o.type === "listing_changed" ? [o.externalListingId, o.status] : null))).toEqual([
      ["prod-1_var-1", "ended"],
      ["prod-1_var-2", "ended"],
    ]);
  });

  it("reads the site removing Mastore as the sign-in being lost", async () => {
    const { c } = connector({});
    const out = await c.parseInbound(c.parseBody(webhook("AppRemoved", { appId: APP_ID })), "AppRemoved");
    expect(out).toEqual([{ type: "auth_revoked", occurredAt: NOW.toISOString() }]);
  });

  it("gives one event the same id however many times Wix signs it", async () => {
    const { c } = connector({});
    const a = await c.verifyWebhook({ headers: {}, rawBody: webhook("AppRemoved", { appId: APP_ID }), url: "" });
    const b = await c.verifyWebhook({ headers: {}, rawBody: webhook("AppRemoved", { appId: APP_ID }), url: "" });
    expect(a.externalEventId).toBe(b.externalEventId);
  });
});

describe("Wix: order poll", () => {
  it("asks for approved and cancelled orders changed since a time, oldest first, and pages by Wix's cursor", async () => {
    const { c, calls } = connector({
      "POST /ecom/v1/orders/search": [
        () => json({ orders: [order()], metadata: { hasNext: true, cursors: { next: "CUR" } } }),
        () => json({ orders: [], metadata: { hasNext: false, cursors: {} } }),
      ],
    });
    const first = await c.pullOrders(account, "2026-11-16T08:00:00Z");
    expect(first).toMatchObject({ kind: "ok", value: { nextCursor: "CUR" } });
    if (first.kind === "ok") expect(first.value.items).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      search: {
        filter: { updatedDate: { $gte: "2026-11-16T08:00:00.000Z" }, status: { $in: ["APPROVED", "CANCELED"] } },
        sort: [{ fieldName: "updatedDate", order: "ASC" }],
        cursorPaging: { limit: 100 },
      },
    });
    const second = await c.pullOrders(account, "2026-11-16T08:00:00Z", "CUR");
    expect(second).toEqual({ kind: "ok", value: { items: [] } });
    expect(calls[1]?.body).toEqual({ search: { cursorPaging: { limit: 100, cursor: "CUR" } } });
  });
});

describe("Wix: first catalogue (V1)", () => {
  const product = {
    id: "p1",
    name: "Canvas Tee",
    numericId: "1700",
    visible: true,
    manageVariants: true,
    priceData: { price: 18.5 },
    stock: { trackInventory: true },
    media: { items: [{ mediaType: "image", image: { url: "https://static.wixstatic.com/media/a.jpg" } }] },
    variants: [
      {
        id: "v-s",
        choices: { Size: "S" },
        variant: { priceData: { price: 18.5 }, sku: "TEE-S", visible: true },
        stock: { trackQuantity: true, quantity: 4 },
      },
      {
        id: "v-l",
        choices: { Size: "L" },
        variant: { priceData: { price: 20 }, sku: "TEE-L", visible: true },
        stock: { trackQuantity: true, quantity: 0 },
      },
    ],
  };
  const plain = {
    id: "p2",
    name: "Mug",
    numericId: "1701",
    visible: true,
    sku: "MUG-1",
    priceData: { price: 9 },
    stock: { trackInventory: false, inStock: true },
  };

  it("imports each variant as a listing, hidden products included", async () => {
    const { c, calls } = connector({
      ...V1,
      "POST /stores-reader/v1/products/query": () => json({ products: [product, plain] }),
    });
    const r = await c.listRemoteListings(account);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.nextCursor).toBeUndefined();
    expect(r.value.items.map((i) => [i.externalListingId, i.title, i.sku, i.quantity, i.price.amountMinor])).toEqual([
      ["p1_v-s", "Canvas Tee - S", "TEE-S", 4, 1850],
      ["p1_v-l", "Canvas Tee - L", "TEE-L", 0, 2000],
      // Wix is not counting the mug: in stock is shown as 1 until the seller sets the real count.
      [`p2_${NO_VARIANT}`, "Mug", "MUG-1", 1, 900],
    ]);
    const q = calls.find((x) => x.url.includes("/products/query"))?.body as {
      includeVariants: boolean;
      includeHiddenProducts: boolean;
      query: { filter: string };
    };
    expect(q.includeVariants).toBe(true);
    expect(q.includeHiddenProducts).toBe(true);
    expect(JSON.parse(q.query.filter)).toEqual({ numericId: { $gt: 0 } });
  });

  it("always says the product is counted when setting stock", async () => {
    const { c, calls } = connector({ ...V1, "PATCH /stores/v2/inventoryItems/product/p1": () => json({}) });
    expect(await c.pushStock(account, ref("p1", "v-s"), 7)).toEqual({ kind: "ok", value: undefined });
    expect(calls.at(-1)?.body).toEqual({
      inventoryItem: { productId: "p1", trackQuantity: true, variants: [{ variantId: "v-s", quantity: 7 }] },
    });
  });

  it("prices a variant through the variants call and a plain product through the product", async () => {
    const { c, calls } = connector({
      ...V1,
      "PATCH /stores/v1/products/p1/variants": () => json({ variants: [] }),
      "PATCH /stores/v1/products/p2": () => json({ product: {} }),
    });
    await c.pushPrice(account, ref("p1", "v-s"), 1999);
    expect(calls.at(-1)?.body).toEqual({ variants: [{ variantIds: ["v-s"], price: 19.99 }] });
    await c.pushPrice(account, ref("p2"), 950);
    expect(calls.at(-1)?.body).toEqual({ product: { priceData: { price: 9.5 } } });
  });

  it("creates a product, then its stock, then its photos", async () => {
    const { c, calls } = connector({
      ...V1,
      "POST /stores/v1/products": () => json({ product: { id: "new-1" } }),
      "PATCH /stores/v2/inventoryItems/product/new-1": () => json({}),
      "POST /stores/v1/products/new-1/media": () => json({}),
    });
    const r = await c.createListing(account, {
      sku: "BAG-1",
      title: "Shopping bag",
      description: "Sturdy.\n\nCanvas.",
      priceMinor: 1250,
      quantity: 5,
      photoUrls: ["https://example.com/a.jpg"],
    });
    expect(r).toEqual({
      kind: "ok",
      value: {
        externalListingId: `new-1_${NO_VARIANT}`,
        externalIds: { productId: "new-1", variantId: NO_VARIANT, catalog: "v1", sku: "BAG-1" },
      },
    });
    const made = calls.find((x) => x.method === "POST" && x.url.endsWith("/stores/v1/products"))?.body as {
      product: Record<string, unknown>;
    };
    expect(made.product).toMatchObject({
      name: "Shopping bag",
      description: "<p>Sturdy.</p><p>Canvas.</p>",
      priceData: { price: 12.5 },
      sku: "BAG-1",
      visible: true,
    });
    expect(calls.at(-1)?.body).toEqual({ media: [{ url: "https://example.com/a.jpg" }] });
  });

  it("takes a new product down again if its stock could not be set", async () => {
    const { c, calls } = connector({
      ...V1,
      "POST /stores/v1/products": () => json({ product: { id: "new-2" } }),
      "PATCH /stores/v2/inventoryItems/product/new-2": () => json({ message: "boom" }, 500),
      "DELETE /stores/v1/products/new-2": () => json({}),
    });
    const r = await c.createListing(account, { sku: "BAG-2", title: "Bag", priceMinor: 500, quantity: 1 });
    expect(r.kind).toBe("retryable");
    expect(calls.at(-1)).toMatchObject({ method: "DELETE" });
  });

  it("delists a plain product by zeroing its stock and hiding it", async () => {
    const { c, calls } = connector({
      ...V1,
      "PATCH /stores/v2/inventoryItems/product/p2": () => json({}),
      "PATCH /stores/v1/products/p2": () => json({ product: {} }),
    });
    expect((await c.delist(account, ref("p2"))).kind).toBe("ok");
    expect(calls.at(-1)?.body).toEqual({ product: { visible: false } });
  });
});

describe("Wix: newer catalogue (V3)", () => {
  const p = {
    id: "p3",
    revision: "4",
    name: "Canvas Tee",
    visible: true,
    options: [
      {
        id: "opt",
        name: "Size",
        optionRenderType: "TEXT_CHOICES",
        choicesSettings: {
          choices: [
            { choiceId: "c-s", name: "S", choiceType: "CHOICE_TEXT", inStock: true },
            { choiceId: "c-l", name: "L", choiceType: "CHOICE_TEXT", inStock: true },
          ],
        },
      },
    ],
    media: {
      itemsInfo: { items: [{ mediaType: "IMAGE", image: { url: "https://static.wixstatic.com/media/b.jpg" } }] },
    },
    variantsInfo: {
      variants: [
        {
          id: "v-s",
          sku: "TEE-S",
          visible: true,
          choices: [{ optionChoiceIds: { optionId: "opt", choiceId: "c-s" }, optionChoiceNames: { choiceName: "S" } }],
          price: { actualPrice: { amount: "18.50", formattedAmount: "£18.50" }, compareAtPrice: { amount: "19" } },
          inventoryStatus: { inStock: true },
        },
        {
          id: "v-l",
          sku: "TEE-L",
          visible: true,
          choices: [{ optionChoiceIds: { optionId: "opt", choiceId: "c-l" }, optionChoiceNames: { choiceName: "L" } }],
          price: { actualPrice: { amount: "20" } },
          inventoryStatus: { inStock: true },
        },
      ],
    },
  };
  const flat = (v: (typeof p.variantsInfo.variants)[number]) => ({
    variantId: v.id,
    sku: v.sku,
    visible: true,
    optionChoices: v.choices,
    price: v.price,
    inventoryStatus: v.inventoryStatus,
    productData: { productId: "p3" },
  });
  const row = (variantId: string, quantity: number, locationId = "loc-default", revision = "2") => ({
    id: `inv-${variantId}-${locationId}`,
    revision,
    productId: "p3",
    variantId,
    locationId,
    trackQuantity: true,
    quantity,
  });

  it("joins products, variants and default-location stock into listings", async () => {
    const { c } = connector({
      ...V3,
      "POST /stores/v3/products/query": () => json({ products: [p], pagingMetadata: { hasNext: false } }),
      "POST /stores/v3/products/query-variants": () =>
        json({ variants: p.variantsInfo.variants.map(flat), pagingMetadata: { hasNext: false } }),
      // The small variant is stocked at two places: only the default one is what the checkout sells.
      "POST /stores/v3/inventory-items/query": () =>
        json({
          inventoryItems: [row("v-s", 4), row("v-s", 90, "loc-warehouse"), row("v-l", 0)],
          pagingMetadata: { cursors: {} },
        }),
      "POST /stores/v3/locations/query": () =>
        json({
          storesLocations: [
            { id: "loc-warehouse", defaultLocation: false },
            { id: "loc-default", defaultLocation: true },
          ],
        }),
    });
    const r = await c.listRemoteListings(account);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(
      r.value.items.map((i) => [
        i.externalListingId,
        i.title,
        i.sku,
        i.quantity,
        i.price.amountMinor,
        i.externalIds.catalog,
      ]),
    ).toEqual([
      ["p3_v-s", "Canvas Tee - S", "TEE-S", 4, 1850, "v3"],
      ["p3_v-l", "Canvas Tee - L", "TEE-L", 0, 2000, "v3"],
    ]);
  });

  it("sets stock against the revision it read, and reads again when Wix says that revision is old", async () => {
    const { c, calls } = connector({
      ...V3,
      "POST /stores/v3/inventory-items/query": [
        () => json({ inventoryItems: [row("v-s", 4, "loc-default", "2")], pagingMetadata: {} }),
        () => json({ inventoryItems: [row("v-s", 3, "loc-default", "3")], pagingMetadata: {} }),
      ],
      "POST /stores/v3/bulk/inventory-items/update": [
        // 200, but the one item in it failed.
        () =>
          json({
            results: [{ itemMetadata: { success: false, error: { code: "INVALID_REVISION" } } }],
            bulkActionMetadata: { totalFailures: 1 },
          }),
        () => json({ results: [{ itemMetadata: { success: true } }], bulkActionMetadata: { totalFailures: 0 } }),
      ],
    });
    expect(await c.pushStock(account, ref("p3", "v-s"), 9)).toEqual({ kind: "ok", value: undefined });
    const updates = calls.filter((x) => x.url.endsWith("/bulk/inventory-items/update")).map((x) => x.body);
    expect(updates).toEqual([
      {
        inventoryItems: [{ inventoryItem: { id: "inv-v-s-loc-default", revision: "2", quantity: 9 } }],
        reason: "MANUAL",
      },
      {
        inventoryItems: [{ inventoryItem: { id: "inv-v-s-loc-default", revision: "3", quantity: 9 } }],
        reason: "MANUAL",
      },
    ]);
  });

  it("starts counting a variant Wix has no stock row for", async () => {
    const { c, calls } = connector({
      ...V3,
      "POST /stores/v3/inventory-items/query": () => json({ inventoryItems: [], pagingMetadata: {} }),
      "POST /stores/v3/inventory-items": () => json({ inventoryItem: { id: "new" } }),
    });
    expect((await c.pushStock(account, ref("p3", "v-s"), 2)).kind).toBe("ok");
    expect(calls.at(-1)?.body).toEqual({ inventoryItem: { productId: "p3", variantId: "v-s", quantity: 2 } });
  });

  it("changes one variant's price by sending every option and every variant back, ids intact", async () => {
    const { c, calls } = connector({
      ...V3,
      "GET /stores/v3/products/p3": () => json({ product: p }),
      "PATCH /stores/v3/products/p3": () => json({ product: { ...p, revision: "5" } }),
    });
    expect((await c.pushPrice(account, ref("p3", "v-s"), 2100)).kind).toBe("ok");
    const sent = (calls.at(-1)?.body as { product: Record<string, unknown> } | undefined)?.product ?? {};
    expect(sent.id).toBe("p3");
    expect(sent.revision).toBe("4");
    expect(sent.options).toEqual([
      {
        id: "opt",
        name: "Size",
        optionRenderType: "TEXT_CHOICES",
        choicesSettings: {
          choices: [
            { choiceId: "c-s", name: "S", choiceType: "CHOICE_TEXT" },
            { choiceId: "c-l", name: "L", choiceType: "CHOICE_TEXT" },
          ],
        },
      },
    ]);
    expect((sent.variantsInfo as { variants: unknown[] }).variants).toEqual([
      // The old "was £19" is below the new price, which Wix refuses, so it is dropped.
      {
        id: "v-s",
        visible: true,
        sku: "TEE-S",
        physicalProperties: {},
        choices: [{ optionChoiceIds: { optionId: "opt", choiceId: "c-s" } }],
        price: { actualPrice: { amount: "21.00" } },
      },
      {
        id: "v-l",
        visible: true,
        sku: "TEE-L",
        physicalProperties: {},
        choices: [{ optionChoiceIds: { optionId: "opt", choiceId: "c-l" } }],
        price: { actualPrice: { amount: "20" } },
      },
    ]);
  });

  it("matches a sale that names no variant to the product's only variant, by fetching the order", async () => {
    const solo = {
      ...p,
      id: "p-solo",
      options: [],
      variantsInfo: {
        variants: [
          {
            id: "v-only",
            sku: "VASE",
            visible: true,
            choices: [],
            price: { actualPrice: { amount: "270" } },
            inventoryStatus: { inStock: true },
          },
        ],
      },
    };
    // Seen on a live V3 store: a product without options has one real variant, but the order line leaves it out.
    const line = {
      id: "L1",
      quantity: 1,
      catalogReference: { catalogItemId: "p-solo", appId: STORES_APP_ID },
      price: { amount: "270" },
    };
    const o = order({ id: "order-9", lineItems: [line] });
    const { c } = connector({
      ...V3,
      "GET /ecom/v1/orders/order-9": () => json({ order: o }),
      "GET /stores/v3/products/p-solo": () => json({ product: solo }),
      "POST /stores/v3/inventory-items/query": () => json({ inventoryItems: [], pagingMetadata: {} }),
      "POST /stores/v3/locations/query": () =>
        json({ storesLocations: [{ id: "loc-default", defaultLocation: true }] }),
    });
    const body = webhook("wix.ecom.v1.order_approved", {
      id: "e9",
      entityId: "order-9",
      actionEvent: { body: { order: o } },
    });
    // The event alone cannot say which variant sold, so it hands back nothing and names the order.
    expect(await c.parseInbound(c.parseBody(body), "wix.ecom.v1.order_approved")).toEqual([]);
    expect((await c.verifyWebhook({ headers: {}, rawBody: body, url: "" })).externalOrderId).toBe("order-9");
    const pulled = await c.pullOrder(account, "order-9");
    expect(pulled).toMatchObject({
      kind: "ok",
      value: [{ type: "sale", externalListingId: "p-solo_v-only", quantity: 1 }],
    });
  });

  it("does not rename a product from one of its several variants", async () => {
    const { c, calls } = connector({ ...V3, "GET /stores/v3/products/p3": () => json({ product: p }) });
    expect(
      (await c.updateListing(account, ref("p3", "v-s"), { title: "Canvas Tee - S (new)", description: "x" })).kind,
    ).toBe("ok");
    expect(calls.some((x) => x.method === "PATCH")).toBe(false);
  });

  it("creates the product, its variant and its stock in one call", async () => {
    const { c, calls } = connector({
      ...V3,
      "POST /stores/v3/products-with-inventory": () =>
        json({
          product: { id: "new-3", variantsInfo: { variants: [{ id: "nv-1" }] } },
          inventoryResults: {
            results: [{ itemMetadata: { success: true } }],
            bulkActionMetadata: { totalFailures: 0 },
          },
        }),
    });
    const r = await c.createListing(account, {
      sku: "BAG-3",
      title: "Shopping bag",
      description: "Sturdy.",
      priceMinor: 1250,
      quantity: 5,
      photoUrls: ["https://example.com/a.jpg"],
      brand: "Nice",
      attributes: { barcode: "5012 3456-78900" },
    });
    expect(r).toEqual({
      kind: "ok",
      value: {
        externalListingId: "new-3_nv-1",
        externalIds: { productId: "new-3", variantId: "nv-1", catalog: "v3", sku: "BAG-3" },
      },
    });
    expect((calls.at(-1)?.body as { product: unknown } | undefined)?.product).toEqual({
      name: "Shopping bag",
      productType: "PHYSICAL",
      physicalProperties: {},
      plainDescription: "<p>Sturdy.</p>",
      visible: true,
      brand: { name: "Nice" },
      media: { itemsInfo: { items: [{ url: "https://example.com/a.jpg" }] } },
      variantsInfo: {
        variants: [
          {
            sku: "BAG-3",
            barcode: "5012345678900",
            visible: true,
            price: { actualPrice: { amount: "12.50" } },
            inventoryItem: { quantity: 5 },
            physicalProperties: {},
          },
        ],
      },
    });
  });

  it("tells the seller plainly when Wix already has that SKU", async () => {
    const { c } = connector({
      ...V3,
      "POST /stores/v3/products-with-inventory": () =>
        json(
          {
            message: "x",
            details: {
              applicationError: {
                code: "SKU_ALREADY_EXIST_ERROR",
                description: "There is already a variant with this sku",
              },
            },
          },
          409,
        ),
    });
    const r = await c.createListing(account, { sku: "BAG-3", title: "Bag", priceMinor: 500, quantity: 1 });
    expect(r).toMatchObject({ kind: "terminal" });
    if (r.kind === "terminal") expect(r.messageForSeller).toContain("BAG-3");
  });

  it("maps Wix's failures to what the job runner should do", async () => {
    const run = async (status: number, body: unknown = {}) => {
      resetVersionCache();
      const { c } = connector({ ...V3, "POST /stores/v3/inventory-items/query": () => json(body, status) });
      return (await c.pushStock(account, ref("p3", "v-s"), 1)).kind;
    };
    expect(await run(429)).toBe("rate_limited");
    expect(await run(401)).toBe("auth_revoked");
    expect(await run(503)).toBe("retryable");
    expect(await run(403)).toBe("terminal");
  });
});

describe("Wix: ids the stock ledger can key on", () => {
  // Found on the first live shop: an id with ":" in it makes every stock event for that listing throw.
  it("joins product and variant without a colon, and splits them back", () => {
    const id = listingId("618dcfe4-8d85-40a9-87c6-0dea57abe644", "9b10eb5c-96fd-4601-9aa8-7c2adc1fca30");
    expect(id).not.toContain(":");
    expect(splitListingId(id)).toEqual({
      productId: "618dcfe4-8d85-40a9-87c6-0dea57abe644",
      variantId: "9b10eb5c-96fd-4601-9aa8-7c2adc1fca30",
    });
    expect(splitListingId(listingId("p1", null))).toEqual({ productId: "p1", variantId: NO_VARIANT });
    expect(() =>
      inboundKey({
        channel: "storefront",
        externalAccountId: "inst-1",
        resource: "listing",
        resourceId: id,
        action: "baseline",
      }),
    ).not.toThrow();
  });
});
