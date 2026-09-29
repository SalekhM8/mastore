import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { DepopConnector, signWebhook } from "@/connectors/depop";
import type { WorkspaceId } from "@/domain/channels/types";

const FIXTURES = path.resolve(__dirname, "../../../src/connectors/depop/fixtures");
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
    if (!key) {
      return new Response(
        JSON.stringify({ errors: [{ code: "no_route", message: `no route for ${method} ${u.pathname}` }] }),
        {
          status: 599,
        },
      );
    }
    return routes[key]?.(rec) ?? new Response("", { status: 599 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

const NOW = new Date("2026-09-26T12:00:30.000Z");
const PKCE_SECRET = "state-secret-that-is-at-least-32-characters-long!";
const WEBHOOK_SECRET = "rncxmdh5v2b37etli3ajb0e8f3xvopel";
const API = "https://partnerapi-staging.depop.com";

function connector(
  routes: Record<string, Route>,
  extra: Partial<ConstructorParameters<typeof DepopConnector>[0]> = {},
) {
  const f = fakeFetch(routes);
  const c = new DepopConnector({
    clientId: "a1b2c3d4e5f6g7h8i9j0",
    clientSecret: "client_secret_abc123",
    pkceSecret: PKCE_SECRET,
    env: "staging",
    webhookSecret: WEBHOOK_SECRET,
    fetch: f.fetch,
    now: () => NOW,
    ...extra,
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws-1" as WorkspaceId,
  channelAccountId: "ca-1",
  externalAccountId: "123456",
  marketplace: "DEPOP_GB",
  credentials: { accessToken: "pat_access", refreshToken: "prt_refresh", scopes: [] },
  settings: {},
};

const tee: ListingRef = {
  channelListingId: "cl-1",
  externalListingId: "MAS-TEE-001",
  externalIds: { sku: "MAS-TEE-001", productId: "7238212", slug: "vintage-nike-t-shirt-7238212" },
};

const SKU_PATH = "/api/v1/products/by-sku/MAS-TEE-001/";

describe("Depop OAuth", () => {
  it("builds the consent URL with plus-joined scopes and a PKCE challenge derived from the state", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({
      workspaceId: "ws-1" as WorkspaceId,
      state: "st4te",
      redirectUri: "https://mastorehq.com/connect/depop/callback",
    });
    expect(url.origin + url.pathname).toBe("https://www.depop.com/settings/oauth/apps/");
    expect(url.search).toContain("scope=shop_read%2Bproducts_read%2Bproducts_write%2Borders_read");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("a1b2c3d4e5f6g7h8i9j0");
    expect(url.searchParams.get("redirect_uri")).toBe("https://mastorehq.com/connect/depop/callback");
    expect(url.searchParams.get("state")).toBe("st4te");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const verifier = createHmac("sha256", PKCE_SECRET).update("depop-pkce:st4te").digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("exchanges the code with client id, secret and the matching verifier in the form", async () => {
    const { c, calls } = connector({ "POST /api/v1/oauth2/access-token/": () => json(fixture("token.json")) });
    const res = await c.exchangeAuthCode({
      code: "0hRoHU5B",
      redirectUri: "https://mastorehq.com/connect/depop/callback",
      params: { code: "0hRoHU5B", state: "st4te" },
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken.startsWith("pat_")).toBe(true);
    expect(res.value.refreshToken?.startsWith("prt_")).toBe(true);
    expect(res.value.expiresAt).toBe(new Date(NOW.getTime() + 3600 * 1000).toISOString());
    expect(calls[0]?.url).toBe(`${API}/api/v1/oauth2/access-token/`);
    const form = new URLSearchParams(calls[0]?.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_id")).toBe("a1b2c3d4e5f6g7h8i9j0");
    expect(form.get("client_secret")).toBe("client_secret_abc123");
    expect(form.get("redirect_uri")).toBe("https://mastorehq.com/connect/depop/callback");
    expect(form.get("code_verifier")).toBe(
      createHmac("sha256", PKCE_SECRET).update("depop-pkce:st4te").digest("base64url"),
    );
  });

  it("refreshes and adopts the rotated refresh token; invalid_refresh_token is auth_revoked", async () => {
    const rotated = { ...JSON.parse(fixture("token.json")), refresh_token: "prt_rotated" };
    const { c, calls } = connector({ "POST /api/v1/oauth2/access-token/": () => json(JSON.stringify(rotated)) });
    const res = await c.refreshCredentials(account.credentials);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value.refreshToken).toBe("prt_rotated");
    expect(new URLSearchParams(calls[0]?.body).get("grant_type")).toBe("refresh_token");
    const bad = connector({
      "POST /api/v1/oauth2/access-token/": () =>
        json(
          JSON.stringify({ code: 401, error: "invalid_refresh_token", message: "Invalid refresh token", id: "x" }),
          401,
        ),
    });
    expect((await bad.c.refreshCredentials(account.credentials)).kind).toBe("auth_revoked");
  });

  it("identifies the seller by id and username with a bearer token", async () => {
    const { c, calls } = connector({ "GET /api/v1/shop/": () => json(fixture("shop.json")) });
    expect(await c.identify(account.credentials)).toEqual({
      kind: "ok",
      value: { externalAccountId: "123456", displayName: "@mastorevintage", marketplace: "DEPOP_GB" },
    });
    expect(calls[0]?.headers.authorization).toBe("Bearer pat_access");
  });
});

describe("Depop stock and price", () => {
  it("pushStock patches quantity on a listing that is on sale, and skips when it already matches", async () => {
    const { c, calls } = connector({
      [`GET ${SKU_PATH}`]: () => json(fixture("product.json")),
      [`PATCH ${SKU_PATH}`]: () => json(fixture("upsert.json")),
    });
    expect((await c.pushStock(account, tee, 3)).kind).toBe("ok");
    const patch = calls.find((r) => r.method === "PATCH");
    expect(JSON.parse(patch?.body ?? "{}")).toEqual({ quantity: 3 });
    const same = connector({ [`GET ${SKU_PATH}`]: () => json(fixture("product.json")) });
    expect((await same.c.pushStock(account, tee, 4)).kind).toBe("ok");
    expect(same.calls.some((r) => r.method === "PATCH")).toBe(false);
  });

  it("pushStock to zero marks the listing sold without reading it first", async () => {
    const { c, calls } = connector({ [`POST ${SKU_PATH}mark-as-sold/`]: () => json("{}") });
    expect((await c.pushStock(account, tee, 0)).kind).toBe("ok");
    expect(calls.length).toBe(1);
    expect(calls[0]?.method).toBe("POST");
  });

  it("pushStock on a sold listing restocks by re-PUTting the listing from its own details", async () => {
    const sold = { ...JSON.parse(fixture("product.json")), status: "STATUS_MARKED_AS_SOLD", quantity: 1 };
    const { c, calls } = connector({
      [`GET ${SKU_PATH}`]: () => json(JSON.stringify(sold)),
      [`PUT ${SKU_PATH}`]: () => json(fixture("upsert.json")),
    });
    expect((await c.pushStock(account, tee, 2)).kind).toBe("ok");
    const put = calls.find((r) => r.method === "PUT");
    const body = JSON.parse(put?.body ?? "{}");
    expect(body.quantity).toBe(2);
    expect(body.brand_name).toBe("Nike");
    expect(body.pictures).toEqual([{ url: "https://media-photos.depop.com/b1/97082934/P0.jpg" }]);
    expect(body.department).toBe("menswear");
    expect(body.size_set_id).toBe(52);
    expect(body.national_shipping_cost).toBe("3.50");
  });

  it("pushPrice patches the price as a two-decimal string", async () => {
    const { c, calls } = connector({ [`PATCH ${SKU_PATH}`]: () => json(fixture("upsert.json")) });
    expect((await c.pushPrice(account, tee, 1999)).kind).toBe("ok");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ price_amount: "19.99" });
  });

  it("maps Depop's error codes: unauthorized to auth_revoked, product_not_found to terminal, 429 with retry-after, 5xx", async () => {
    const at = (status: number, body: string, headers: Record<string, string> = {}) =>
      connector({ [`PATCH ${SKU_PATH}`]: () => json(body, status, headers) });
    expect(
      (
        await at(401, JSON.stringify({ id: "e", errors: [{ code: "unauthorized", message: "expired" }] })).c.pushPrice(
          account,
          tee,
          1,
        )
      ).kind,
    ).toBe("auth_revoked");
    const nf = await at(
      404,
      JSON.stringify({ id: "e", errors: [{ code: "product_not_found", message: "No product" }] }),
    ).c.pushPrice(account, tee, 1);
    expect(nf.kind).toBe("terminal");
    if (nf.kind === "terminal") expect(nf.code).toBe("depop.not_found");
    const banned = await at(
      422,
      JSON.stringify({ id: "e", errors: [{ code: "product_has_been_banned", message: "Banned." }] }),
    ).c.pushPrice(account, tee, 1);
    expect(banned.kind).toBe("terminal");
    if (banned.kind === "terminal") {
      expect(banned.code).toBe("depop.product_has_been_banned");
      expect(banned.messageForSeller).toBe("Banned.");
    }
    expect(await at(429, "{}", { "retry-after": "4" }).c.pushPrice(account, tee, 1)).toEqual({
      kind: "rate_limited",
      retryAfterMs: 4000,
    });
    expect((await at(503, "{}").c.pushPrice(account, tee, 1)).kind).toBe("retryable");
  });

  it("delist marks the listing sold and treats a missing listing as done", async () => {
    const { c } = connector({ [`POST ${SKU_PATH}mark-as-sold/`]: () => json("{}", 404) });
    expect((await c.delist(account, tee)).kind).toBe("ok");
  });
});

describe("Depop listing creation and edits", () => {
  const draft = {
    sku: "MAS-TEE-001",
    title: "Mastore Test Tee",
    description: "Worn twice, no marks.",
    priceMinor: 1250,
    quantity: 5,
    condition: "used_very_good",
    photoUrls: ["https://cdn.example.com/tee.jpg"],
    brand: "Nike",
    attributes: { depop_department: "menswear", depop_product_type: "tshirts", depop_shipping_gbp: "3.50" },
  };

  it("PUTs the listing by SKU with department, product type, condition, brand and shipping", async () => {
    const { c, calls } = connector({ [`PUT ${SKU_PATH}`]: () => json(fixture("upsert.json")) });
    const res = await c.createListing(account, draft);
    expect(res).toEqual({
      kind: "ok",
      value: {
        externalListingId: "MAS-TEE-001",
        externalIds: { sku: "MAS-TEE-001", productId: "7238212", slug: "vintage-nike-t-shirt-7238212" },
      },
    });
    const put = calls[0];
    expect(put?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      address: { country_code: "GB" },
      description: "Mastore Test Tee\n\nWorn twice, no marks.",
      price_currency: "GBP",
      price_amount: "12.50",
      national_shipping_cost: "3.50",
      quantity: 5,
      pictures: [{ url: "https://cdn.example.com/tee.jpg" }],
      department: "menswear",
      product_type: "tshirts",
      condition: "used_excellent",
      brand_name: "Nike",
      attributes: {},
    });
  });

  it("refuses without a department and product type, before calling Depop", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, { ...draft, attributes: {} });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("depop.needs_category");
    expect(calls.length).toBe(0);
  });

  it("surfaces Depop's own rejection", async () => {
    const { c } = connector({
      [`PUT ${SKU_PATH}`]: () =>
        json(
          JSON.stringify({ id: "e", errors: [{ code: "invalid_size", message: "Size 10 is not valid for tshirts." }] }),
          422,
        ),
    });
    const res = await c.createListing(account, draft);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.messageForSeller).toBe("Size 10 is not valid for tshirts.");
  });

  it("updateListing with only a price patches; with details it re-PUTs the listing keeping what Depop has", async () => {
    const priceOnly = connector({ [`PATCH ${SKU_PATH}`]: () => json(fixture("upsert.json")) });
    expect((await priceOnly.c.updateListing(account, tee, { priceMinor: 1399 })).kind).toBe("ok");
    expect(JSON.parse(priceOnly.calls[0]?.body ?? "{}")).toEqual({ price_amount: "13.99" });
    const { c, calls } = connector({
      [`GET ${SKU_PATH}`]: () => json(fixture("product.json")),
      [`PUT ${SKU_PATH}`]: () => json(fixture("upsert.json")),
    });
    expect(
      (
        await c.updateListing(account, tee, {
          title: "Mastore Tee v2",
          description: "Fresh description",
          priceMinor: 1500,
        })
      ).kind,
    ).toBe("ok");
    const body = JSON.parse(calls.find((r) => r.method === "PUT")?.body ?? "{}");
    expect(body.description).toBe("Mastore Tee v2\n\nFresh description");
    expect(body.price_amount).toBe("15.00");
    expect(body.quantity).toBe(4);
    expect(body.condition).toBe("used_excellent");
    expect(body.size_set_id).toBe(52);
    expect(body.attributes).toEqual({ material: ["cotton"] });
  });
});

describe("Depop listing reads", () => {
  it("snapshotListing reads quantity, price and the first description line as the title; sold listings show 0", async () => {
    const { c } = connector({ [`GET ${SKU_PATH}`]: () => json(fixture("product.json")) });
    expect(await c.snapshotListing(account, tee)).toEqual({
      kind: "ok",
      value: { available: 4, priceMinor: 1250, title: "Mastore Test Tee", status: "active" },
    });
    const deleted = connector({
      [`GET ${SKU_PATH}`]: () =>
        json(JSON.stringify({ ...JSON.parse(fixture("product.json")), status: "STATUS_DELETED" })),
    });
    const d = await deleted.c.snapshotListing(account, tee);
    if (d.kind === "ok") expect(d.value).toMatchObject({ available: 0, status: "ended" });
  });

  it("listRemoteListings pages with the cursor and maps sold listings as active with quantity 0", async () => {
    const { c, calls } = connector({ "GET /api/v1/products/?": () => json(fixture("products_page.json")) });
    const res = await c.listRemoteListings(account);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.nextCursor).toBe("NzIwODg1MXwyMDI1");
    expect(res.value.items.map((i) => [i.externalListingId, i.quantity, i.status, i.price.amountMinor])).toEqual([
      ["MAS-TEE-001", 4, "active", 1250],
      ["MAS-A2102D", 0, "active", 4000],
    ]);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("state")).toBe("all");
    expect(u.searchParams.get("limit")).toBe("100");
    await c.listRemoteListings(account, "NzIwODg1MXwyMDI1");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("cursor")).toBe("NzIwODg1MXwyMDI1");
  });
});

describe("Depop orders", () => {
  it("pullOrders maps a paid order to one sale per line at the sold price, and a cancelled order to cancellations", async () => {
    const { c, calls } = connector({ "GET /api/v1/orders/?": () => json(fixture("orders_page.json")) });
    const res = await c.pullOrders(account, "2026-09-26T09:00:00.000Z");
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "435017619960",
        externalLineId: "2490660",
        externalListingId: "MAS-TEE-001",
        quantity: 1,
        unitPrice: { amountMinor: 1100, currency: "GBP" },
        occurredAt: "2026-09-26T11:20:05Z",
      },
      {
        type: "cancellation",
        externalOrderId: "435017619999",
        externalLineId: "2490700",
        quantity: 1,
        occurredAt: "2026-09-26T08:00:00Z",
      },
    ]);
    expect(res.value.nextCursor).toBeUndefined();
    expect(new URL(calls[0]?.url ?? "").searchParams.get("from")).toBe("2026-09-26T09:00:00.000Z");
  });

  it("pullOrder fetches one order by purchase id", async () => {
    const { c } = connector({ "GET /api/v1/orders/435017619960/": () => json(fixture("order.json")) });
    const res = await c.pullOrder(account, "435017619960");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value[0]?.type).toBe("sale");
  });
});

describe("Depop webhooks", () => {
  const ts = String(Math.floor(NOW.getTime() / 1000) - 20);
  it("verifies X-Depop-Signature = hex HMAC(secret, timestamp.body), routes by seller and names the order", async () => {
    const { c } = connector({});
    const body = fixture("webhook_order_new.json");
    const sig = signWebhook(WEBHOOK_SECRET, ts, body);
    expect(sig).toBe(createHmac("sha256", WEBHOOK_SECRET).update(`${ts}.${body}`).digest("hex"));
    const res = await c.verifyWebhook({
      headers: { "x-depop-signature": sig, "x-depop-timestamp": ts },
      rawBody: body,
      url: "",
    });
    expect(res).toEqual({
      valid: true,
      externalEventId: "a210923f-c1f3-4d84-a2bd-7f18c68553e2:v1:order.new:2026-09-26T11:20:06Z",
      topic: "v1:order.new",
      externalAccountId: "123456",
      externalOrderId: "435017619960",
    });
  });

  it("rejects a wrong signature, a stale timestamp, and everything without a configured secret", async () => {
    const { c } = connector({});
    const body = fixture("webhook_order_new.json");
    expect(
      (
        await c.verifyWebhook({
          headers: { "x-depop-signature": "00", "x-depop-timestamp": ts },
          rawBody: body,
          url: "",
        })
      ).valid,
    ).toBe(false);
    const old = String(Math.floor(NOW.getTime() / 1000) - 3600);
    expect(
      (
        await c.verifyWebhook({
          headers: { "x-depop-signature": signWebhook(WEBHOOK_SECRET, old, body), "x-depop-timestamp": old },
          rawBody: body,
          url: "",
        })
      ).valid,
    ).toBe(false);
    const none = connector({}, { webhookSecret: undefined });
    expect(
      (
        await none.c.verifyWebhook({
          headers: { "x-depop-signature": signWebhook(WEBHOOK_SECRET, ts, body), "x-depop-timestamp": ts },
          rawBody: body,
          url: "",
        })
      ).valid,
    ).toBe(false);
  });

  it("parseInbound emits the sale straight from an order webhook, and listing_changed from a product webhook", async () => {
    const { c } = connector({});
    const sale = await c.parseInbound(JSON.parse(fixture("webhook_order_new.json")), "v1:order.new");
    expect(sale).toEqual([
      {
        type: "sale",
        externalOrderId: "435017619960",
        externalLineId: "2490660",
        externalListingId: "MAS-TEE-001",
        quantity: 1,
        unitPrice: { amountMinor: 1100, currency: "GBP" },
        occurredAt: "2026-09-26T11:20:05Z",
      },
    ]);
    expect(await c.parseInbound(JSON.parse(fixture("webhook_product_update.json")), "v1:product.update")).toEqual([
      {
        type: "listing_changed",
        externalListingId: "MAS-TEE-001",
        quantity: 2,
        status: "active",
        occurredAt: "2026-09-26T12:00:00Z",
      },
    ]);
    expect(await c.parseInbound({}, "v1:product.like")).toEqual([]);
  });
});

describe("Depop misc", () => {
  it("healthCheck reads the shop", async () => {
    const { c, calls } = connector({ "GET /api/v1/shop/": () => json(fixture("shop.json")) });
    expect((await c.healthCheck(account)).ok).toBe(true);
    expect(calls[0]?.url).toBe(`${API}/api/v1/shop/`);
  });

  it("uses the production host when configured", async () => {
    const { c, calls } = connector({ "GET /api/v1/shop/": () => json("{}", 500) }, { env: "production" });
    await c.healthCheck(account);
    expect(calls[0]?.url.startsWith("https://partnerapi.depop.com/")).toBe(true);
  });
});
