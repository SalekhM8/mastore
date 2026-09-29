import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { OnBuyConnector, resetTokenCache } from "@/connectors/onbuy";
import type { WorkspaceId } from "@/domain/channels/types";

const FIXTURES = path.resolve(__dirname, "../../../src/connectors/onbuy/fixtures");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
type Route = (req: Recorded) => Response | Promise<Response>;

function fakeFetch(routes: Record<string, Route>) {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers as Record<string, string>) ?? {})) headers[k.toLowerCase()] = v;
    const rec: Recorded = { url, method, headers, body: typeof init?.body === "string" ? init.body : "" };
    calls.push(rec);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => {
      const [m, prefix] = k.split(" ");
      return m === method && (u.pathname + u.search).startsWith(prefix ?? "");
    });
    if (!key)
      return new Response(JSON.stringify({ error: { message: `no route for ${method} ${u.pathname}` } }), {
        status: 599,
      });
    return routes[key]?.(rec) ?? new Response("", { status: 599 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

const NOW = new Date("2026-09-26T12:00:30.000Z");
const API = "https://api.onbuy.com/v2";
const TOKEN_ROUTE = { "POST /v2/auth/request-token": () => json(fixture("token.json")) };

function connector(
  routes: Record<string, Route>,
  extra: Partial<ConstructorParameters<typeof OnBuyConnector>[0]> = {},
) {
  const f = fakeFetch({ ...TOKEN_ROUTE, ...routes });
  const c = new OnBuyConnector({ fetch: f.fetch, now: () => NOW, ...extra });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws-1" as WorkspaceId,
  channelAccountId: "ca-1",
  externalAccountId: "14052",
  marketplace: "ONBUY_GB",
  credentials: {
    accessToken: "",
    scopes: [],
    extra: { consumerKey: "ck_live_0123456789abcdef", secretKey: "sk_live_fedcba9876543210", sellerId: "14052" },
  },
  settings: {},
};

const tee: ListingRef = {
  channelListingId: "cl-1",
  externalListingId: "MAS-TEE-001",
  externalIds: { sku: "MAS-TEE-001", opc: "8PU2TDFLEE" },
};

beforeEach(() => resetTokenCache());

describe("OnBuy auth", () => {
  it("has no OAuth: no authorize URL, token capability, code exchange is terminal", async () => {
    const { c } = connector({});
    expect(c.capabilities()).toMatchObject({
      auth: "token",
      webhooks: false,
      createListings: true,
      multiQuantity: true,
    });
    expect(c.buildAuthorizeUrl()).toBeNull();
    const ex = await c.exchangeAuthCode();
    expect(ex.kind).toBe("terminal");
  });

  it("requests a token with the seller's keys as a form and sends it raw in Authorization", async () => {
    const { c, calls } = connector({ "GET /v2/sellers/14052": () => json(fixture("seller.json")) });
    const id = await c.identify(account.credentials);
    expect(id).toEqual({
      kind: "ok",
      value: { externalAccountId: "14052", displayName: "Mastore Test Seller", marketplace: "ONBUY_GB" },
    });
    expect(calls[0]?.url).toBe(`${API}/auth/request-token`);
    expect(calls[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(calls[0]?.body);
    expect(form.get("consumer_key")).toBe("ck_live_0123456789abcdef");
    expect(form.get("secret_key")).toBe("sk_live_fedcba9876543210");
    expect(calls[1]?.headers.authorization).toBe("58a3f1c2d9e04b7a8c6f5e4d3c2b1a09");
    expect(calls[1]?.headers["provider-token"]).toBeUndefined();
  });

  it("adds the Provider-Token header when Mastore holds a partner token", async () => {
    const { c, calls } = connector(
      { "GET /v2/sellers/14052": () => json(fixture("seller.json")) },
      { providerToken: "prov-abc" },
    );
    await c.identify(account.credentials);
    expect(calls[1]?.headers["provider-token"]).toBe("prov-abc");
  });

  it("reuses one token across calls in the same process and does not persist it", async () => {
    const { c, calls } = connector({ "GET /v2/listings?": () => json(fixture("listings.json")) });
    await c.listRemoteListings(account);
    await c.listRemoteListings(account);
    expect(calls.filter((x) => x.url.endsWith("/auth/request-token"))).toHaveLength(1);
    const refreshed = await c.refreshCredentials(account.credentials);
    expect(refreshed.kind).toBe("ok");
    if (refreshed.kind === "ok") expect(refreshed.value.extra?.secretKey).toBe("sk_live_fedcba9876543210");
  });

  it("rejected keys are auth_revoked; missing keys are auth_revoked without a request", async () => {
    const bad = connector({ "POST /v2/auth/request-token": () => json(fixture("error-401.json"), 401) });
    const res = await bad.c.pushStock(account, tee, 1);
    expect(res.kind).toBe("auth_revoked");
    const none = connector({});
    const r2 = await none.c.pushStock({ ...account, credentials: { accessToken: "", scopes: [] } }, tee, 1);
    expect(r2.kind).toBe("auth_revoked");
    expect(none.calls).toHaveLength(0);
  });

  it("identify needs a seller id and passes through the seller lookup failure", async () => {
    const { c } = connector({ "GET /v2/sellers/14052": () => json(fixture("error-401.json"), 401) });
    const missing = await c.identify({ accessToken: "", scopes: [], extra: { consumerKey: "a", secretKey: "b" } });
    expect(missing.kind).toBe("terminal");
    const res = await c.identify(account.credentials);
    expect(res.kind).toBe("auth_revoked");
  });

  it("health check reads the seller record", async () => {
    const ok = connector({ "GET /v2/sellers/14052": () => json(fixture("seller.json")) });
    expect((await ok.c.healthCheck(account)).ok).toBe(true);
    const down = connector({ "GET /v2/sellers/14052": () => json("{}", 503) });
    const h = await down.c.healthCheck(account);
    expect(h.ok).toBe(false);
    expect(h.detail).toContain("503");
  });
});

describe("OnBuy listings", () => {
  it("lists offers by page keyed on SKU with GBP minor units", async () => {
    const { c, calls } = connector({ "GET /v2/listings?": () => json(fixture("listings.json")) });
    const page = await c.listRemoteListings(account);
    expect(page.kind).toBe("ok");
    if (page.kind !== "ok") return;
    expect(page.value.nextCursor).toBeUndefined();
    expect(page.value.items[0]).toMatchObject({
      externalListingId: "MAS-TEE-001",
      externalIds: { sku: "MAS-TEE-001", opc: "8PU2TDFLEE" },
      sku: "MAS-TEE-001",
      quantity: 3,
      price: { amountMinor: 2499, currency: "GBP" },
      status: "active",
      photoUrls: ["https://cdn.onbuy.com/images/8PU2TDFLEE/tee.jpg"],
    });
    const u = new URL(calls[1]?.url ?? "");
    expect(u.searchParams.get("site_id")).toBe("2000");
    expect(u.searchParams.get("limit")).toBe("100");
    expect(u.searchParams.get("offset")).toBe("0");
  });

  it("pages by offset while a full page came back and more rows remain", async () => {
    const full = {
      results: Array.from({ length: 100 }, (_, i) => ({ sku: `S${i}`, stock: 1, price: "1.00" })),
      metadata: { total_rows: 150 },
    };
    const { c } = connector({ "GET /v2/listings?": () => json(JSON.stringify(full)) });
    const page = await c.listRemoteListings(account);
    if (page.kind === "ok") expect(page.value.nextCursor).toBe("100");
  });

  it("pushes stock through PUT /listings/by-sku with site_id and a single entry", async () => {
    const { c, calls } = connector({ "PUT /v2/listings/by-sku": () => json(fixture("by-sku-ok.json")) });
    const res = await c.pushStock(account, tee, 7);
    expect(res.kind).toBe("ok");
    expect(calls[1]?.method).toBe("PUT");
    expect(calls[1]?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({ site_id: 2000, listings: [{ sku: "MAS-TEE-001", stock: 7 }] });
  });

  it("pushes price as pounds with two decimals", async () => {
    const { c, calls } = connector({ "PUT /v2/listings/by-sku": () => json(fixture("by-sku-ok.json")) });
    const res = await c.pushPrice(account, tee, 1999);
    expect(res.kind).toBe("ok");
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({
      site_id: 2000,
      listings: [{ sku: "MAS-TEE-001", price: 19.99 }],
    });
  });

  it("a per-SKU error inside a 200 is terminal and names the SKU problem", async () => {
    const { c } = connector({ "PUT /v2/listings/by-sku": () => json(fixture("by-sku-error.json")) });
    const res = await c.pushStock(account, tee, 1);
    expect(res).toEqual({ kind: "terminal", code: "onbuy.not_found", messageForSeller: "SKU not found" });
  });

  it("maps 429 to rate_limited with Retry-After, 5xx to retryable, 401 to auth_revoked", async () => {
    const limited = connector({ "PUT /v2/listings/by-sku": () => json("{}", 429, { "retry-after": "120" }) });
    expect(await limited.c.pushStock(account, tee, 1)).toEqual({ kind: "rate_limited", retryAfterMs: 120_000 });
    const down = connector({ "PUT /v2/listings/by-sku": () => json("{}", 502) });
    expect((await down.c.pushStock(account, tee, 1)).kind).toBe("retryable");
    const revoked = connector({ "PUT /v2/listings/by-sku": () => json(fixture("error-401.json"), 401) });
    expect((await revoked.c.pushStock(account, tee, 1)).kind).toBe("auth_revoked");
  });

  it("delist sets stock to zero rather than deleting the offer", async () => {
    const { c, calls } = connector({ "PUT /v2/listings/by-sku": () => json(fixture("by-sku-ok.json")) });
    const res = await c.delist(account, tee);
    expect(res.kind).toBe("ok");
    expect(calls.some((x) => x.method === "DELETE")).toBe(false);
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({ site_id: 2000, listings: [{ sku: "MAS-TEE-001", stock: 0 }] });
  });

  it("snapshot reads the live offer by SKU and reports a missing one as ended", async () => {
    const { c, calls } = connector({ "GET /v2/listings?": () => json(fixture("listings.json")) });
    const snap = await c.snapshotListing(account, tee);
    expect(snap).toEqual({
      kind: "ok",
      value: { available: 3, priceMinor: 2499, title: "Vintage Nike T-Shirt Large", status: "active" },
    });
    expect(new URL(calls[1]?.url ?? "").searchParams.get("filter[sku]")).toBe("MAS-TEE-001");
    const gone = connector({ "GET /v2/listings?": () => json(fixture("listings-empty.json")) });
    const s2 = await gone.c.snapshotListing(account, tee);
    if (s2.kind === "ok") expect(s2.value.status).toBe("ended");
  });

  it("pullListingQuantities reads each SKU", async () => {
    const { c } = connector({ "GET /v2/listings?": () => json(fixture("listings.json")) });
    const q = await c.pullListingQuantities(account, [tee]);
    expect(q.kind).toBe("ok");
    if (q.kind === "ok") expect(q.value.get("MAS-TEE-001")).toBe(3);
  });

  it("updateListing only pushes price; other edits are OnBuy's catalogue and are a no-op", async () => {
    const { c, calls } = connector({ "PUT /v2/listings/by-sku": () => json(fixture("by-sku-ok.json")) });
    expect((await c.updateListing(account, tee, { title: "New title" })).kind).toBe("ok");
    expect(calls).toHaveLength(0);
    expect((await c.updateListing(account, tee, { priceMinor: 2599 })).kind).toBe("ok");
    expect(JSON.parse(calls[1]?.body ?? "").listings[0].price).toBe(25.99);
  });
});

describe("OnBuy createListing", () => {
  const draft = {
    sku: "MAS-TEE-001",
    title: "Vintage Nike T-Shirt Large",
    priceMinor: 2499,
    quantity: 3,
    condition: "new",
    photoUrls: ["https://cdn.mastorehq.com/tee.jpg"],
    attributes: { barcode: "5060012345678" },
  };

  it("finds the OPC by barcode then posts an offer keyed by condition", async () => {
    const { c, calls } = connector({
      "GET /v2/products?": () => json(fixture("product-search.json")),
      "POST /v2/products/8PU2TDFLEE/listings": () => json(fixture("create-listing.json")),
    });
    const res = await c.createListing(account, draft);
    expect(res).toEqual({
      kind: "ok",
      value: {
        externalListingId: "MAS-TEE-001",
        externalIds: { sku: "MAS-TEE-001", opc: "8PU2TDFLEE", condition: "new" },
      },
    });
    const search = new URL(calls[1]?.url ?? "");
    expect(search.searchParams.get("filter[field]")).toBe("product_code");
    expect(search.searchParams.get("filter[query]")).toBe("5060012345678");
    expect(JSON.parse(calls[2]?.body ?? "")).toEqual({
      site_id: 2000,
      listings: { new: { sku: "MAS-TEE-001", price: 24.99, stock: 3, handling_time: 1 } },
    });
  });

  it("uses a given OPC without searching and maps used grades to refurbished", async () => {
    const { c, calls } = connector({
      "POST /v2/products/ABCDEFGHIJ/listings": () => json(fixture("create-listing.json")),
    });
    const res = await c.createListing(account, {
      ...draft,
      condition: "used_good",
      attributes: { opc: "ABCDEFGHIJ", onbuy_handling_days: "2" },
    });
    expect(res.kind).toBe("ok");
    expect(calls.some((x) => x.url.includes("/products?"))).toBe(false);
    expect(JSON.parse(calls[1]?.body ?? "").listings).toEqual({
      "refurbished-ungraded": { sku: "MAS-TEE-001", price: 24.99, stock: 3, handling_time: 2 },
    });
  });

  it("no barcode or OPC is a terminal that tells the seller what to add", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, { ...draft, attributes: {} });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("onbuy.needs_barcode");
    expect(calls.filter((x) => !x.url.endsWith("/auth/request-token"))).toHaveLength(0);
  });

  it("a barcode OnBuy does not know is terminal and names the barcode", async () => {
    const { c } = connector({
      "GET /v2/products?": () => json(JSON.stringify({ results: [], metadata: { total_rows: 0 } })),
    });
    const res = await c.createListing(account, draft);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") {
      expect(res.code).toBe("onbuy.barcode_not_found");
      expect(res.messageForSeller).toContain("5060012345678");
    }
  });

  it("a rejected offer surfaces OnBuy's message", async () => {
    const { c } = connector({
      "GET /v2/products?": () => json(fixture("product-search.json")),
      "POST /v2/products/8PU2TDFLEE/listings": () =>
        json(JSON.stringify({ success: false, error: { message: "Delivery template required" } })),
    });
    const res = await c.createListing(account, draft);
    expect(res).toEqual({
      kind: "terminal",
      code: "onbuy.listing.rejected",
      messageForSeller: "Delivery template required",
    });
  });
});

describe("OnBuy orders", () => {
  it("polls modified orders of every status and emits sales and cancellations per line", async () => {
    const { c, calls } = connector({ "GET /v2/orders?": () => json(fixture("orders.json")) });
    const page = await c.pullOrders(account, "2026-09-26T10:00:00.000Z");
    expect(page.kind).toBe("ok");
    if (page.kind !== "ok") return;
    const u = new URL(calls[1]?.url ?? "");
    expect(u.searchParams.get("site_id")).toBe("2000");
    expect(u.searchParams.get("filter[status]")).toBe("all");
    expect(u.searchParams.get("filter[modified_since]")).toBe("2026-09-26 10:00:00");
    expect(u.searchParams.get("sort[modified]")).toBe("asc");
    expect(page.value.nextCursor).toBeUndefined();
    expect(page.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "F0Y1UK2Z",
        externalLineId: "F0Y1UK2Z:991001",
        externalListingId: "MAS-TEE-001",
        quantity: 2,
        unitPrice: { amountMinor: 2499, currency: "GBP" },
        occurredAt: "2026-09-26T11:58:10.000Z",
      },
      {
        type: "cancellation",
        externalOrderId: "F0Y1UK3A",
        externalLineId: "F0Y1UK3A:991010",
        quantity: 1,
        occurredAt: "2026-09-26T10:30:00.000Z",
      },
    ]);
  });

  it("never reads buyer fields from an order", () => {
    const raw = JSON.parse(fixture("orders.json"));
    expect(raw.results[0].buyer).toBeDefined();
    const src = readFileSync(path.resolve(__dirname, "../../../src/connectors/onbuy/schemas.ts"), "utf8");
    for (const field of ["buyer", "delivery_address", "billing_address", "email", "phone"])
      expect(src).not.toMatch(new RegExp(`\\b${field}:`));
  });

  it("pullOrder fetches one order by id", async () => {
    const { c, calls } = connector({ "GET /v2/orders/F0Y1UK2Z?": () => json(fixture("order.json")) });
    const res = await c.pullOrder(account, "F0Y1UK2Z");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value).toHaveLength(1);
    expect(new URL(calls[1]?.url ?? "").searchParams.get("site_id")).toBe("2000");
  });

  it("pages by offset with a cursor", async () => {
    const one = JSON.parse(fixture("orders.json"));
    const full = {
      results: Array.from({ length: 100 }, (_, i) => ({ ...one.results[0], order_id: `O${i}` })),
      metadata: { total_rows: 120 },
    };
    const { c, calls } = connector({ "GET /v2/orders?": () => json(JSON.stringify(full)) });
    const page = await c.pullOrders(account, "2026-09-26T10:00:00.000Z", "100");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("offset")).toBe("100");
    if (page.kind === "ok") expect(page.value.nextCursor).toBeUndefined();
    const first = await c.pullOrders(account, "2026-09-26T10:00:00.000Z");
    if (first.kind === "ok") expect(first.value.nextCursor).toBe("100");
  });

  it("has no webhooks: verification is always invalid and parseInbound is empty", async () => {
    const { c } = connector({});
    const v = await c.verifyWebhook({ headers: {}, rawBody: "{}", url: "https://mastorehq.com/api/webhooks/onbuy" });
    expect(v.valid).toBe(false);
    expect(await c.parseInbound()).toEqual([]);
  });
});
