import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { signWebhook, TikTokConnector } from "@/connectors/tiktok";
import { needsCipher, sign } from "@/connectors/tiktok/http";
import type { WorkspaceId } from "@/domain/channels/types";

const FIXTURES = path.resolve(__dirname, "../../../src/connectors/tiktok/fixtures");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  formData?: FormData;
}
type Route = (req: Recorded) => Response | Promise<Response>;

function fakeFetch(routes: Record<string, Route>) {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers as Record<string, string>) ?? {})) headers[k.toLowerCase()] = v;
    const rec: Recorded = {
      url,
      method,
      headers,
      body: typeof init?.body === "string" ? init.body : "",
      ...(init?.body instanceof FormData ? { formData: init.body } : {}),
    };
    calls.push(rec);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => {
      const [m, prefix] = k.split(" ");
      return m === method && u.pathname.startsWith(prefix ?? "");
    });
    if (!key)
      return new Response(JSON.stringify({ code: 99999, message: `no route for ${method} ${u.pathname}` }), {
        status: 599,
      });
    return routes[key]?.(rec) ?? new Response("", { status: 599 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

const NOW = new Date("2026-09-26T10:00:00.000Z");
const APP_KEY = "6ld2g9aqro6et";
const APP_SECRET = "1914e34e43df94c4bbaf73b7c9faef2251361test";
const SHOP = "7495000000000000123";
const CIPHER = "ROW_cipher_GB_abc";
const PRODUCT = "1729000000000000999";
const SKU = "1729000000000001000";
const WH = "7000000000000000001";

function connector(
  routes: Record<string, Route>,
  extra: Partial<ConstructorParameters<typeof TikTokConnector>[0]> = {},
) {
  const f = fakeFetch(routes);
  const c = new TikTokConnector({
    appKey: APP_KEY,
    appSecret: APP_SECRET,
    serviceId: "7689445395167987476",
    env: "production",
    fetch: f.fetch,
    now: () => NOW,
    ...extra,
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws-1" as WorkspaceId,
  channelAccountId: "ca-1",
  externalAccountId: SHOP,
  marketplace: "TIKTOK_GB",
  credentials: {
    accessToken: "ROW_access",
    refreshToken: "ROW_refresh",
    scopes: [],
    extra: { shopId: SHOP, shopCipher: CIPHER, shopName: "Mastore Test Shop", shopRegion: "GB" },
  },
  settings: {},
};

const tee: ListingRef = {
  channelListingId: "cl-1",
  externalListingId: PRODUCT,
  externalIds: { productId: PRODUCT, skuId: SKU, warehouseId: WH, sellerSku: "MAS-TEE-001" },
};

const API = "https://open-api.tiktokglobalshop.com";

/** Recompute the signature the way TikTok does, from the request that was actually sent. */
function expectedSign(req: Recorded): string {
  const u = new URL(req.url);
  const q: Record<string, string> = {};
  u.searchParams.forEach((v, k) => {
    q[k] = v;
  });
  const isMultipart = Boolean(req.formData);
  return sign(
    { appKey: APP_KEY, appSecret: APP_SECRET, env: "production" },
    u.pathname,
    q,
    isMultipart ? "" : req.body,
  );
}

describe("TikTok Shop request signing", () => {
  it("signs app_secret + path + sorted query + body + app_secret with HMAC-SHA256 hex, excluding sign and access_token", () => {
    const cfg = { appKey: APP_KEY, appSecret: APP_SECRET, env: "production" as const };
    const s = sign(
      cfg,
      "/product/202309/products/search",
      { timestamp: "1790420000", app_key: APP_KEY, page_size: "100", sign: "x", access_token: "y" },
      '{"a":1}',
    );
    const message = `${APP_SECRET}/product/202309/products/search${`app_key${APP_KEY}`}page_size100timestamp1790420000{"a":1}${APP_SECRET}`;
    expect(s).toBe(createHmac("sha256", APP_SECRET).update(message).digest("hex"));
  });

  it("omits shop_cipher on the endpoints that reject it", () => {
    expect(needsCipher("/product/202309/images/upload", "POST")).toBe(false);
    expect(needsCipher("/authorization/202309/shops", "GET")).toBe(false);
    expect(needsCipher("/product/202309/brands", "POST")).toBe(false);
    expect(needsCipher("/product/202309/brands", "GET")).toBe(true);
    expect(needsCipher("/product/202309/products/search", "POST")).toBe(true);
    expect(needsCipher("/order/202309/orders/search", "POST")).toBe(true);
  });
});

describe("TikTok Shop OAuth", () => {
  it("builds the services.tiktokshop.com consent link with the service id and state", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({ workspaceId: "ws-1" as WorkspaceId, state: "st4te", redirectUri: "ignored" });
    expect(url.origin + url.pathname).toBe("https://services.tiktokshop.com/open/authorize");
    expect(url.searchParams.get("service_id")).toBe("7689445395167987476");
    expect(url.searchParams.get("state")).toBe("st4te");
    const legacy = connector({}, { serviceId: undefined });
    const u2 = legacy.c.buildAuthorizeUrl({ workspaceId: "ws-1" as WorkspaceId, state: "s", redirectUri: "" });
    expect(u2.origin + u2.pathname).toBe("https://auth.tiktok-shops.com/oauth/authorize");
    expect(u2.searchParams.get("app_key")).toBe(APP_KEY);
  });

  it("exchanges the code at the auth host with the secret in the query, then fetches the shops and keeps the UK cipher", async () => {
    const { c, calls } = connector({
      "GET /api/v2/token/get": () => json(fixture("token.json")),
      "GET /authorization/202309/shops": () => json(fixture("shops.json")),
    });
    const res = await c.exchangeAuthCode({ code: "TTP_code", redirectUri: "ignored" });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken).toBe("ROW_abcdef123456");
    expect(res.value.refreshToken).toBe("ROW_refresh987654");
    expect(res.value.expiresAt).toBe(new Date(1790000000 * 1000).toISOString());
    expect(res.value.extra).toMatchObject({
      shopId: SHOP,
      shopCipher: CIPHER,
      shopName: "Mastore Test Shop",
      shopRegion: "GB",
    });
    const tok = new URL(calls[0]?.url ?? "");
    expect(tok.origin + tok.pathname).toBe("https://auth.tiktok-shops.com/api/v2/token/get");
    expect(tok.searchParams.get("app_key")).toBe(APP_KEY);
    expect(tok.searchParams.get("app_secret")).toBe(APP_SECRET);
    expect(tok.searchParams.get("auth_code")).toBe("TTP_code");
    expect(tok.searchParams.get("grant_type")).toBe("authorized_code");
    const shops = calls[1];
    const su = new URL(shops?.url ?? "");
    expect(su.origin + su.pathname).toBe(`${API}/authorization/202309/shops`);
    expect(shops?.headers["x-tts-access-token"]).toBe("ROW_abcdef123456");
    expect(su.searchParams.has("shop_cipher")).toBe(false);
    expect(su.searchParams.get("sign")).toBe(expectedSign(shops as Recorded));
  });

  it("treats code !== 0 from the token server as auth_revoked even on HTTP 200", async () => {
    const { c } = connector({ "GET /api/v2/token/get": () => json(fixture("error_token.json")) });
    expect((await c.exchangeAuthCode({ code: "bad", redirectUri: "" })).kind).toBe("auth_revoked");
  });

  it("refreshes with the refresh token and keeps the shop cipher", async () => {
    const { c, calls } = connector({ "GET /api/v2/token/refresh": () => json(fixture("token.json")) });
    const res = await c.refreshCredentials(account.credentials);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken).toBe("ROW_abcdef123456");
    expect(res.value.extra?.shopCipher).toBe(CIPHER);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("grant_type")).toBe("refresh_token");
    expect(u.searchParams.get("refresh_token")).toBe("ROW_refresh");
  });

  it("identifies the account by the shop kept at connect time", async () => {
    const { c } = connector({});
    expect(await c.identify(account.credentials)).toEqual({
      kind: "ok",
      value: { externalAccountId: SHOP, displayName: "Mastore Test Shop", marketplace: "TIKTOK_GB" },
    });
    const none = await c.identify({ accessToken: "t", scopes: [] });
    expect(none.kind).toBe("terminal");
  });
});

describe("TikTok Shop stock and price", () => {
  it("pushStock posts the SKU and warehouse quantity with a valid signature, cipher and token", async () => {
    const { c, calls } = connector({
      [`POST /product/202309/products/${PRODUCT}/inventory/update`]: () => json(fixture("ok.json")),
      [`GET /product/202309/products/${PRODUCT}`]: () => json(fixture("product_detail.json")),
    });
    const res = await c.pushStock(account, tee, 3);
    expect(res).toEqual({ kind: "ok", value: undefined });
    const req = calls[0] as Recorded;
    const u = new URL(req.url);
    expect(u.origin + u.pathname).toBe(`${API}/product/202309/products/${PRODUCT}/inventory/update`);
    expect(u.searchParams.get("app_key")).toBe(APP_KEY);
    expect(u.searchParams.get("shop_cipher")).toBe(CIPHER);
    expect(u.searchParams.get("timestamp")).toBe(String(Math.floor(NOW.getTime() / 1000)));
    expect(u.searchParams.get("sign")).toBe(expectedSign(req));
    expect(req.headers["x-tts-access-token"]).toBe("ROW_access");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(req.body)).toEqual({ skus: [{ id: SKU, inventory: [{ warehouse_id: WH, quantity: 3 }] }] });
  });

  it("pushStock reactivates a product the seller had deactivated when stock returns", async () => {
    const deactivated = JSON.parse(fixture("product_detail.json"));
    deactivated.data.status = "SELLER_DEACTIVATED";
    const { c, calls } = connector({
      [`POST /product/202309/products/${PRODUCT}/inventory/update`]: () => json(fixture("ok.json")),
      [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(deactivated)),
      "POST /product/202309/products/activate": () => json(fixture("ok.json")),
    });
    expect((await c.pushStock(account, tee, 2)).kind).toBe("ok");
    const activate = calls.find((r) => r.url.includes("/products/activate"));
    expect(JSON.parse(activate?.body ?? "{}")).toEqual({ product_ids: [PRODUCT] });
  });

  it("pushStock resolves a missing SKU or warehouse id from the product before updating", async () => {
    const { c, calls } = connector({
      [`GET /product/202309/products/${PRODUCT}`]: () => json(fixture("product_detail.json")),
      [`POST /product/202309/products/${PRODUCT}/inventory/update`]: () => json(fixture("ok.json")),
    });
    const bare: ListingRef = { channelListingId: "cl-1", externalListingId: PRODUCT, externalIds: {} };
    expect((await c.pushStock(account, bare, 1)).kind).toBe("ok");
    const update = calls.find((r) => r.url.includes("/inventory/update"));
    expect(JSON.parse(update?.body ?? "{}").skus[0]).toEqual({
      id: SKU,
      inventory: [{ warehouse_id: WH, quantity: 1 }],
    });
  });

  it("pushPrice posts the price as a two-decimal string in GBP", async () => {
    const { c, calls } = connector({
      [`POST /product/202309/products/${PRODUCT}/prices/update`]: () => json(fixture("ok.json")),
    });
    expect((await c.pushPrice(account, tee, 1999)).kind).toBe("ok");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      skus: [{ id: SKU, price: { amount: "19.99", currency: "GBP" } }],
    });
  });

  it("maps code !== 0 messages: token errors to auth_revoked, not-found to terminal, others to terminal with TikTok's text; HTTP 429 and 5xx", async () => {
    const at = (body: string, status = 200, headers: Record<string, string> = {}) =>
      connector({ [`POST /product/202309/products/${PRODUCT}/prices/update`]: () => json(body, status, headers) });
    expect((await at(fixture("error_token.json")).c.pushPrice(account, tee, 1)).kind).toBe("auth_revoked");
    const nf = await at(JSON.stringify({ code: 12052900, message: "product does not exist" })).c.pushPrice(
      account,
      tee,
      1,
    );
    expect(nf.kind).toBe("terminal");
    if (nf.kind === "terminal") expect(nf.code).toBe("tiktok.not_found");
    const other = await at(JSON.stringify({ code: 12052001, message: "price out of range" })).c.pushPrice(
      account,
      tee,
      1,
    );
    expect(other.kind).toBe("terminal");
    if (other.kind === "terminal") {
      expect(other.code).toBe("tiktok.12052001");
      expect(other.messageForSeller).toBe("price out of range");
    }
    expect(await at("{}", 429, { "retry-after": "2" }).c.pushPrice(account, tee, 1)).toEqual({
      kind: "rate_limited",
      retryAfterMs: 2000,
    });
    expect((await at("oops", 503).c.pushPrice(account, tee, 1)).kind).toBe("retryable");
    expect((await at("{}", 401).c.pushPrice(account, tee, 1)).kind).toBe("auth_revoked");
  });

  it("delist deactivates the product", async () => {
    const { c, calls } = connector({ "POST /product/202309/products/deactivate": () => json(fixture("ok.json")) });
    expect((await c.delist(account, tee)).kind).toBe("ok");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ product_ids: [PRODUCT] });
  });

  it("refuses to act for an account with no shop cipher", async () => {
    const { c, calls } = connector({});
    const res = await c.pushStock({ ...account, credentials: { accessToken: "t", scopes: [] } }, tee, 1);
    expect(res.kind).toBe("auth_revoked");
    expect(calls.length).toBe(0);
  });
});

describe("TikTok Shop listing creation and edits", () => {
  const draft = {
    sku: "MAS-TEE-001",
    title: "Mastore Test Tee, Medium, Navy",
    description: "Worn twice, no marks.",
    priceMinor: 1250,
    quantity: 5,
    condition: "used_very_good",
    photoUrls: ["https://cdn.example.com/tee.jpg"],
    attributes: { tiktok_category_id: "601226" },
  };

  it("uploads photos, finds the default warehouse and creates the product with one SKU", async () => {
    const { c, calls } = connector({
      "GET /logistics/202309/warehouses": () => json(fixture("warehouses.json")),
      "GET /tee.jpg": () => new Response("jpegbytes", { status: 200 }),
      "POST /product/202309/images/upload": () => json(fixture("image_upload.json")),
      "POST /product/202309/products": () => json(fixture("product_created.json")),
    });
    const res = await c.createListing(account, draft);
    expect(res).toEqual({
      kind: "ok",
      value: {
        externalListingId: PRODUCT,
        externalIds: { productId: PRODUCT, skuId: SKU, warehouseId: WH, sellerSku: "MAS-TEE-001" },
        processing: true,
      },
    });
    const upload = calls.find((r) => r.url.includes("/images/upload")) as Recorded;
    expect(upload.formData?.get("use_case")).toBe("MAIN_IMAGE");
    expect(upload.formData?.get("data")).toBeInstanceOf(Blob);
    expect(new URL(upload.url).searchParams.has("shop_cipher")).toBe(false);
    expect(new URL(upload.url).searchParams.get("sign")).toBe(expectedSign(upload));
    const create = calls.find(
      (r) => r.method === "POST" && new URL(r.url).pathname === "/product/202309/products",
    ) as Recorded;
    expect(JSON.parse(create.body)).toEqual({
      save_mode: "LISTING",
      title: "Mastore Test Tee, Medium, Navy",
      description: "Worn twice, no marks.",
      category_id: "601226",
      main_images: [{ uri: "tos-maliva-i-o3syd03w52-us/tee-main" }],
      skus: [
        {
          seller_sku: "MAS-TEE-001",
          price: { amount: "12.50", currency: "GBP" },
          inventory: [{ warehouse_id: WH, quantity: 5 }],
        },
      ],
      package_weight: { value: "0.50", unit: "KILOGRAM" },
      package_dimensions: { length: "30", width: "20", height: "5", unit: "CENTIMETER" },
      is_cod_allowed: false,
      is_pre_owned: true,
    });
    expect(new URL(create.url).searchParams.get("sign")).toBe(expectedSign(create));
  });

  it("refuses without a category, and explains a shop with no warehouse", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, { ...draft, attributes: {} });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("tiktok.needs_category");
    expect(calls.length).toBe(0);
    const none = connector({
      "GET /logistics/202309/warehouses": () =>
        json(JSON.stringify({ code: 0, message: "", data: { warehouses: [] } })),
    });
    const r2 = await none.c.createListing(account, draft);
    expect(r2.kind).toBe("terminal");
    if (r2.kind === "terminal") expect(r2.code).toBe("tiktok.no_warehouse");
  });

  it("surfaces TikTok's own rejection message on create", async () => {
    const { c } = connector({
      "GET /logistics/202309/warehouses": () => json(fixture("warehouses.json")),
      "GET /tee.jpg": () => new Response("jpegbytes", { status: 200 }),
      "POST /product/202309/images/upload": () => json(fixture("image_upload.json")),
      "POST /product/202309/products": () =>
        json(JSON.stringify({ code: 12052012, message: "category_id: not a leaf category" })),
    });
    const res = await c.createListing(account, draft);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.messageForSeller).toBe("category_id: not a leaf category");
  });

  it("updateListing rewrites the price, re-uploads photos and partial-edits title and description", async () => {
    const { c, calls } = connector({
      [`POST /product/202309/products/${PRODUCT}/prices/update`]: () => json(fixture("ok.json")),
      "GET /a.jpg": () => new Response("a", { status: 200 }),
      "POST /product/202309/images/upload": () => json(fixture("image_upload.json")),
      [`POST /product/202309/products/${PRODUCT}/partial_edit`]: () => json(fixture("ok.json")),
    });
    const res = await c.updateListing(account, tee, {
      title: "Mastore Tee v2",
      description: "Fresh description",
      priceMinor: 1399,
      photoUrls: ["https://cdn.example.com/a.jpg"],
    });
    expect(res.kind).toBe("ok");
    const edit = calls.find((r) => r.url.includes("/partial_edit"));
    expect(JSON.parse(edit?.body ?? "{}")).toEqual({
      title: "Mastore Tee v2",
      description: "Fresh description",
      main_images: [{ uri: "tos-maliva-i-o3syd03w52-us/tee-main" }],
    });
    expect(JSON.parse(calls.find((r) => r.url.includes("/prices/update"))?.body ?? "{}").skus[0].price.amount).toBe(
      "13.99",
    );
  });

  it("updateListing with nothing to change makes no call", async () => {
    const { c, calls } = connector({});
    expect((await c.updateListing(account, tee, {})).kind).toBe("ok");
    expect(calls.length).toBe(0);
  });
});

describe("TikTok Shop listing reads", () => {
  it("snapshotListing sums warehouse quantities, reads the sale price and title, and maps deactivated to ended", async () => {
    const { c } = connector({
      [`GET /product/202309/products/${PRODUCT}`]: () => json(fixture("product_detail.json")),
    });
    expect(await c.snapshotListing(account, tee)).toEqual({
      kind: "ok",
      value: {
        available: 4,
        priceMinor: 1250,
        title: "Mastore Test Tee, Medium, Navy",
        status: "active",
        review: { state: "live" },
      },
    });
    const off = JSON.parse(fixture("product_detail.json"));
    off.data.status = "PLATFORM_DEACTIVATED";
    const gone = connector({ [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(off)) });
    const g = await gone.c.snapshotListing(account, tee);
    if (g.kind === "ok") {
      expect(g.value.status).toBe("ended");
      expect(g.value.available).toBe(0);
    }
  });

  it("TikTok's product review: in review is waiting; turned down carries TikTok's reasons and suggestions", async () => {
    const pending = JSON.parse(fixture("product_detail.json"));
    pending.data.status = "PENDING";
    const p = connector({ [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(pending)) });
    const pr = await p.c.snapshotListing(account, tee);
    expect(pr.kind === "ok" && pr.value.review).toEqual({ state: "processing" });
    if (pr.kind === "ok") expect(pr.value.available).toBe(4);

    const failed = JSON.parse(fixture("product_detail.json"));
    failed.data.status = "FAILED";
    failed.data.audit_failed_reasons = [
      {
        position: "product",
        reasons: ["The main image does not show the product clearly"],
        suggestions: ["Use a clear photo of the product on a plain background"],
      },
    ];
    const f = connector({ [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(failed)) });
    const fr = await f.c.snapshotListing(account, tee);
    expect(fr.kind).toBe("ok");
    if (fr.kind !== "ok") return;
    expect(fr.value.status).toBe("active");
    expect(fr.value.review?.state).toBe("problem");
    expect(fr.value.review?.badge).toBe("Rejected by TikTok");
    expect(fr.value.review?.message).toBe(
      "TikTok turned this listing down, so buyers cannot see it. The main image does not show the product clearly. TikTok suggests: Use a clear photo of the product on a plain background. Change it in Mastore and save: TikTok checks it again, and this page updates by itself.",
    );
  });

  it("getRemoteListing reads one product TikTok announced, in review, with its stock", async () => {
    const pending = JSON.parse(fixture("product_detail.json"));
    pending.data.status = "PENDING";
    const { c } = connector({ [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(pending)) });
    const r = await c.getRemoteListing(account, PRODUCT);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect([r.value.externalListingId, r.value.status, r.value.quantity]).toEqual([PRODUCT, "active", 4]);
    expect(r.value.review).toEqual({ state: "processing" });
  });

  it("getListingDetails returns the description as plain text, with photos, brand and barcode", async () => {
    const detail = JSON.parse(fixture("product_detail.json"));
    detail.data.description = "<p>A simple ceramic mug.</p><p>Holds 300ml &amp; is dishwasher safe.</p>";
    detail.data.brand = { id: "7000000000000000777", name: "Mastore Test" };
    detail.data.skus[0].identifier_code = { code: "5012345678900", type: "EAN" };
    const { c } = connector({ [`GET /product/202309/products/${PRODUCT}`]: () => json(JSON.stringify(detail)) });
    const r = await c.getListingDetails(account, tee);
    expect(r.kind).toBe("ok");
    if (r.kind !== "ok") return;
    expect(r.value.description).toBe("A simple ceramic mug.\nHolds 300ml & is dishwasher safe.");
    expect(r.value.brand).toBe("Mastore Test");
    expect(r.value.barcode).toBe("5012345678900");
    expect(r.value.photoUrls.length).toBeGreaterThan(0);
  });

  it("a product still in TikTok's review imports with its stock", async () => {
    const search = JSON.parse(fixture("product_search.json"));
    search.data.products = [{ ...search.data.products[0], status: "PENDING" }];
    search.data.next_page_token = "";
    const { c } = connector({ "POST /product/202309/products/search": () => json(JSON.stringify(search)) });
    const res = await c.listRemoteListings(account);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.value.items.map((x) => [x.status, x.quantity])).toEqual([["active", 4]]);
      expect(res.value.items[0]?.review).toEqual({ state: "processing" });
    }
  });

  it("listRemoteListings pages products/search and maps SKU, warehouse, price and quantity", async () => {
    const { c, calls } = connector({
      "POST /product/202309/products/search": () => json(fixture("product_search.json")),
    });
    const res = await c.listRemoteListings(account);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.nextCursor).toBe("eyJvZmZzZXQiOjEwMH0=");
    expect(res.value.items).toEqual([
      {
        externalListingId: PRODUCT,
        externalIds: { productId: PRODUCT, skuId: SKU, warehouseId: WH, sellerSku: "MAS-TEE-001" },
        title: "Mastore Test Tee, Medium, Navy",
        sku: "MAS-TEE-001",
        quantity: 4,
        price: { amountMinor: 1250, currency: "GBP" },
        status: "active",
        photoUrls: [],
      },
      {
        externalListingId: "1729000000000000555",
        externalIds: {
          productId: "1729000000000000555",
          skuId: "1729000000000000556",
          warehouseId: WH,
          sellerSku: "MAS-A2102D",
        },
        title: "Trainers UK 9",
        sku: "MAS-A2102D",
        quantity: 0,
        price: { amountMinor: 4000, currency: "GBP" },
        status: "active",
        photoUrls: [],
      },
    ]);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("page_size")).toBe("100");
    await c.listRemoteListings(account, "eyJvZmZzZXQiOjEwMH0=");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("page_token")).toBe("eyJvZmZzZXQiOjEwMH0=");
  });

  it("pullListingQuantities reads each product and treats a missing one as zero", async () => {
    const { c } = connector({
      [`GET /product/202309/products/${PRODUCT}`]: () => json(fixture("product_detail.json")),
      "GET /product/202309/products/999": () => json(JSON.stringify({ code: 12052900, message: "product not found" })),
    });
    const res = await c.pullListingQuantities(account, [
      tee,
      { channelListingId: "cl-2", externalListingId: "999", externalIds: {} },
    ]);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok")
      expect([...res.value.entries()]).toEqual([
        [PRODUCT, 4],
        ["999", 0],
      ]);
  });
});

describe("TikTok Shop orders", () => {
  it("pullOrders maps each line item to one unit sold, cancelled orders to cancellations, and pages by token", async () => {
    const { c, calls } = connector({ "POST /order/202309/orders/search": () => json(fixture("orders_search.json")) });
    const res = await c.pullOrders(account, "2026-09-26T09:00:00.000Z");
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "576461413038785752",
        externalLineId: "577086391418817272",
        externalListingId: PRODUCT,
        quantity: 1,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: new Date(1790420407 * 1000).toISOString(),
      },
      {
        type: "sale",
        externalOrderId: "576461413038785752",
        externalLineId: "577086391418817273",
        externalListingId: PRODUCT,
        quantity: 1,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: new Date(1790420407 * 1000).toISOString(),
      },
      {
        type: "cancellation",
        externalOrderId: "576461413038785999",
        externalLineId: "577086391418818000",
        quantity: 1,
        occurredAt: new Date(1790408000 * 1000).toISOString(),
      },
    ]);
    expect(res.value.nextCursor).toBe("b3JkZXJzLXBhZ2UtMg==");
    const req = calls[0] as Recorded;
    const u = new URL(req.url);
    expect(u.searchParams.get("sort_field")).toBe("update_time");
    expect(u.searchParams.get("page_size")).toBe("100");
    expect(JSON.parse(req.body)).toEqual({ update_time_ge: Math.floor(Date.parse("2026-09-26T09:00:00.000Z") / 1000) });
    expect(u.searchParams.get("sign")).toBe(expectedSign(req));
    await c.pullOrders(account, "2026-09-26T09:00:00.000Z", "b3JkZXJzLXBhZ2UtMg==");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("page_token")).toBe("b3JkZXJzLXBhZ2UtMg==");
  });

  it("pullReturns turns a buyer's return into one return per line, skipping refund-only and cancelled requests", async () => {
    const { c, calls } = connector({
      "POST /return_refund/202309/returns/search": () => json(fixture("returns_search.json")),
    });
    const res = await c.pullReturns(account, "2026-09-26T09:00:00.000Z");
    expect(res).toEqual({
      kind: "ok",
      value: [
        {
          type: "return",
          externalOrderId: "576461413038785752",
          externalLineId: "577086391418817272",
          quantity: 1,
          occurredAt: new Date(1790500000 * 1000).toISOString(),
          reason: "Item not as described",
        },
      ],
    });
    const req = calls[0];
    expect(new URL(req?.url ?? "").searchParams.get("shop_cipher")).toBe(CIPHER);
    expect(JSON.parse(req?.body ?? "{}")).toEqual({
      create_time_ge: Math.floor(Date.parse("2026-09-26T09:00:00.000Z") / 1000),
    });
  });

  it("pullOrder also returns a buyer's return on that order, so the return webhook reaches Returns at once", async () => {
    const { c, calls } = connector({
      "GET /order/202309/orders": () => json(fixture("orders_by_id.json")),
      "POST /return_refund/202309/returns/search": () => json(fixture("returns_search.json")),
    });
    const res = await c.pullOrder(account, "576461413038785752");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value.map((e) => e.type)).toEqual(["sale", "return"]);
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({ order_ids: ["576461413038785752"] });
  });

  it("pullOrder still delivers the order when the returns lookup fails", async () => {
    const { c } = connector({
      "GET /order/202309/orders": () => json(fixture("orders_by_id.json")),
      "POST /return_refund/202309/returns/search": () =>
        json(JSON.stringify({ code: 105005, message: "no scope" }), 200),
    });
    const res = await c.pullOrder(account, "576461413038785752");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value.map((e) => e.type)).toEqual(["sale"]);
  });

  it("pullOrder fetches one order by id and counts an unpaid order as a sale, since TikTok holds stock from placement", async () => {
    const { c, calls } = connector({ "GET /order/202309/orders": () => json(fixture("orders_by_id.json")) });
    const res = await c.pullOrder(account, "576461413038785752");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.value.length).toBe(1);
      expect(res.value[0]?.type).toBe("sale");
    }
    expect(new URL(calls[0]?.url ?? "").searchParams.get("ids")).toBe("576461413038785752");
  });
});

describe("TikTok Shop webhooks", () => {
  it("verifies Authorization = hex HMAC(app_secret, app_key + body), routes by shop and names the order", async () => {
    const { c } = connector({});
    const body = fixture("webhook_order.json");
    const cfg = { appKey: APP_KEY, appSecret: APP_SECRET, env: "production" as const };
    const sig = signWebhook(cfg, body);
    expect(sig).toBe(
      createHmac("sha256", APP_SECRET)
        .update(APP_KEY + body)
        .digest("hex"),
    );
    const res = await c.verifyWebhook({ headers: { authorization: sig }, rawBody: body, url: "" });
    expect(res).toEqual({
      valid: true,
      externalEventId: "7012345678901234567",
      topic: "ORDER_STATUS_CHANGE",
      externalAccountId: SHOP,
      externalOrderId: "576461413038785752",
    });
  });

  it("rejects a wrong or missing signature", async () => {
    const { c } = connector({});
    const body = fixture("webhook_order.json");
    expect((await c.verifyWebhook({ headers: { authorization: "00" }, rawBody: body, url: "" })).valid).toBe(false);
    expect((await c.verifyWebhook({ headers: {}, rawBody: body, url: "" })).valid).toBe(false);
  });

  it("parseInbound leaves order events to the order fetch and turns product events into listing_changed", async () => {
    const { c } = connector({});
    expect(await c.parseInbound(JSON.parse(fixture("webhook_order.json")), "ORDER_STATUS_CHANGE")).toEqual([]);
    const body = fixture("webhook_product.json");
    const cfg = { appKey: APP_KEY, appSecret: APP_SECRET, env: "production" as const };
    const v = await c.verifyWebhook({ headers: { authorization: signWebhook(cfg, body) }, rawBody: body, url: "" });
    expect(v.topic).toBe("PRODUCT_CHANGE");
    expect(await c.parseInbound(JSON.parse(body), "PRODUCT_CHANGE")).toEqual([
      {
        type: "listing_changed",
        externalListingId: PRODUCT,
        occurredAt: new Date(1790421000 * 1000).toISOString(),
        detailsOnly: true,
        status: "ended",
      },
    ]);
  });
});

describe("TikTok Shop misc", () => {
  it("healthCheck confirms the shop is still authorised", async () => {
    const { c } = connector({ "GET /authorization/202309/shops": () => json(fixture("shops.json")) });
    expect((await c.healthCheck(account)).ok).toBe(true);
    const other = connector({ "GET /authorization/202309/shops": () => json(fixture("shops.json")) });
    expect((await other.c.healthCheck({ ...account, externalAccountId: "nope" })).ok).toBe(false);
  });
});

describe("TikTok Shop listing planning", () => {
  it("maps chosen attribute values to TikTok ids, and custom values by name when allowed", async () => {
    const { productAttributes, toRequirements } = await import("@/connectors/tiktok/taxonomy");
    const attrs = [
      {
        id: "100",
        name: "Material",
        is_required: true,
        is_customizable: false,
        values: [{ id: "1", name: "Ceramic" }],
      },
      { id: "200", name: "Style", is_required: false, is_customizable: true, values: [] },
      { id: "300", name: "Pattern", is_required: true, is_customizable: false, values: [{ id: "9", name: "Floral" }] },
    ];
    expect(toRequirements(attrs).map((r) => [r.name, r.required, r.selectionOnly])).toEqual([
      ["Material", true, true],
      ["Style", false, false],
      ["Pattern", true, true],
    ]);
    expect(productAttributes(attrs, { Material: "ceramic", Style: "Retro", Pattern: "Striped" })).toEqual([
      { id: "100", values: [{ id: "1" }] },
      { id: "200", values: [{ name: "Retro" }] },
    ]);
  });
});

describe("TikTok required details", () => {
  it("reads TikTok's own spelling of the required flag, so a required detail is asked for before publishing", async () => {
    // As TikTok returned it live on 29 Oct 2026: "is_requried", not "is_required".
    const { c } = connector({
      "GET /product/202309/categories/839824/attributes": () =>
        json(
          JSON.stringify({
            code: 0,
            message: "Success",
            data: {
              attributes: [
                {
                  id: "100393",
                  name: "Neckline",
                  type: "PRODUCT_PROPERTY",
                  is_requried: true,
                  is_customizable: true,
                  values: [],
                },
                {
                  id: "101063",
                  name: "Hfss",
                  type: "PRODUCT_PROPERTY",
                  is_requried: false,
                  is_customizable: true,
                  values: [],
                },
              ],
            },
          }),
        ),
    });
    const r = await c.categoryRequirements(account, "839824");
    expect(r).toMatchObject({ kind: "ok" });
    if (r.kind !== "ok") return;
    expect(r.value.filter((q) => q.required).map((q) => q.name)).toEqual(["Neckline"]);
  });
});

describe("TikTok parcel weight", () => {
  it("defaults to 0.5 kg when the shop has no default, as the settings page says", async () => {
    const { TikTokConnector } = await import("@/connectors/tiktok");
    const c = new TikTokConnector({ appKey: "k", appSecret: "s", serviceId: "x", env: "production" } as never);
    const q = c.listingQuestions({ settings: {} } as never);
    expect(q[0]?.defaultValue).toBe("0.5");
    const set = c.listingQuestions({ settings: { defaults: { tiktok_weight_kg: "1.2" } } } as never);
    expect(set[0]?.defaultValue).toBe("1.2");
  });
});

describe("TikTok missing permission", () => {
  it("reports a missing scope as a fixable problem, not a revoked login", async () => {
    const { unwrap } = await import("@/connectors/tiktok/http");
    const r = unwrap(
      {
        status: 401,
        headers: new Headers(),
        text: "",
        json: {
          code: 105005,
          message: "Access denied. This app has not been granted any access scope required by this endpoint.",
        },
      },
      "warehouse lookup",
    );
    expect(r).toMatchObject({ kind: "terminal", code: "tiktok.scope_missing" });
  });
});

describe("TikTok parcel size", () => {
  it("reads L x W x H in several spellings and refuses anything else", async () => {
    const { parseSizeCm } = await import("@/connectors/tiktok");
    expect(parseSizeCm("30 x 20 x 5")).toEqual({ length: 30, width: 20, height: 5 });
    expect(parseSizeCm("22.5x15x3")).toEqual({ length: 22.5, width: 15, height: 3 });
    expect(parseSizeCm("30, 20, 5")).toEqual({ length: 30, width: 20, height: 5 });
    expect(parseSizeCm("30 x 20")).toBeNull();
    expect(parseSizeCm("0 x 20 x 5")).toBeNull();
  });
});

describe("TikTok stock and product webhooks (shapes recorded 19 Oct 2026)", () => {
  const inventory = (trigger: string, available: number) =>
    `{"type":68,"tts_notification_id":"7698375244667209494","seller_open_id":"OPEN","timestamp":1792417664,"data":{"change_detail":[{"available_quantity_delta":-2,"idempotency_key":"k","occurred_at":"2026-10-19T13:47:44.182506983Z","trigger_source":"${trigger}"}],"event_id":"e","occurred_at":"2026-10-19T13:47:44.182506983Z","product_id":1729959633815836999,"quantity_snapshot_after_change":{"in_shop_quantity":${available},"total_available_quantity":${available},"total_committed_quantity":0,"total_quantity":${available}},"seller_id":7494968150333162823,"sku_id":1729959634514581831}}`;
  const product =
    '{"type":15,"tts_notification_id":"7698373611934222102","shop_id":"7494968150333162823","timestamp":1792417284,"data":{"change_source":"","changed_fields":["others"],"product_id":1729959633815836999,"update_time":1792417284}}';

  it("accepts an inventory event that names the shop as data.seller_id, keeping the 19-digit ids exact", async () => {
    const { verify, sign } = await import("@/connectors/tiktok/webhooks");
    const cfg = { appKey: "key", appSecret: "secret" } as never;
    const body = inventory("manual_adjustment", 3);
    const v = verify(cfg, { headers: { authorization: sign(cfg, body) }, rawBody: body } as never);
    expect(v).toMatchObject({ valid: true, topic: "INVENTORY_CHANGE", externalAccountId: "7494968150333162823" });
  });

  it("follows a seller's own stock edit, and ignores Mastore's echoed updates", async () => {
    const { parseBody, parseInbound } = await import("@/connectors/tiktok/webhooks");
    expect(parseInbound(parseBody(inventory("manual_adjustment", 3)), "INVENTORY_CHANGE")).toEqual([
      {
        type: "listing_changed",
        externalListingId: "1729959633815836999",
        quantity: 3,
        occurredAt: "2026-10-19T13:47:44.182506983Z",
      },
    ]);
    expect(parseInbound(parseBody(inventory("api_sync", 5)), "INVENTORY_CHANGE")).toEqual([]);
  });

  it("turns a product event with a numeric id into a details-only change with the exact id", async () => {
    const { parseBody, parseInbound, topicOf } = await import("@/connectors/tiktok/webhooks");
    const payload = parseBody(product) as { data: Record<string, unknown> };
    expect(topicOf(payload.data)).toBe("PRODUCT_CHANGE");
    expect(parseInbound(payload, "PRODUCT_CHANGE")).toMatchObject([
      { type: "listing_changed", externalListingId: "1729959633815836999", detailsOnly: true },
    ]);
  });
});

describe("TikTok category from the product's words", () => {
  const leaves = [
    { id: "601210", name: "Menswear & Underwear › Men's Suits & Sets › Men's Clothing Sets" },
    { id: "601291", name: "Womenswear & Underwear › Women's Suits & Sets › Women's Clothing Sets" },
    { id: "600042", name: "Kitchenware › Drinkware › Mugs" },
    { id: "863624", name: "Kitchenware › Cookware › Cookware Sets" },
    { id: "1", name: "Books, Magazines & Audio › Children's Books › Picture Books" },
    { id: "2", name: "Books, Magazines & Audio › Fiction › Fiction Books" },
  ];
  it("a bone china mug 'set of 2' is Mugs, chosen with confidence, never clothing sets", async () => {
    const { rankByWords } = await import("@/connectors/tiktok/taxonomy");
    const r = rankByWords(leaves, "V&A William Morris Wild Tulip Fine Bone China Mugs - Set of 2");
    expect(r[0]).toMatchObject({ id: "600042", confident: true });
    expect(r.map((c) => c.id)).not.toContain("601210");
  });
  it("a vague title gets suggestions but nothing pre-picked", async () => {
    const { rankByWords } = await import("@/connectors/tiktok/taxonomy");
    const r = rankByWords(leaves, "Book C");
    expect(r.length).toBe(2);
    expect(r.every((c) => c.confident === false)).toBe(true);
  });
});
