import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import { EtsyConnector, signWebhook } from "@/connectors/etsy";
import type { WorkspaceId } from "@/domain/channels/types";

const FIXTURES = path.resolve(__dirname, "../../../src/connectors/etsy/fixtures");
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
      return m === method && (u.pathname + u.search).startsWith(prefix ?? "");
    });
    if (!key) return new Response(JSON.stringify({ error: `no route for ${method} ${u.pathname}` }), { status: 599 });
    return routes[key]?.(rec) ?? new Response("", { status: 599 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const json = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

const NOW = new Date("2026-09-26T10:00:00.000Z");
const SHOP = "44556677";
const PKCE_SECRET = "state-secret-that-is-at-least-32-characters-long!";
const WEBHOOK_SECRET = `whsec_${Buffer.from("etsy-webhook-signing-secret-bytes").toString("base64")}`;

function connector(routes: Record<string, Route>, extra: Partial<ConstructorParameters<typeof EtsyConnector>[0]> = {}) {
  const f = fakeFetch(routes);
  const c = new EtsyConnector({
    keystring: "1aa2bb33c44d55eeeeee6fff",
    sharedSecret: "a1b2c3d4e5",
    pkceSecret: PKCE_SECRET,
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
  externalAccountId: SHOP,
  marketplace: "ETSY_GB",
  credentials: {
    accessToken: "12345678.access",
    refreshToken: "12345678.refresh",
    scopes: [],
    extra: { userId: "12345678" },
  },
  settings: {},
};

const tee: ListingRef = {
  channelListingId: "cl-1",
  externalListingId: "1706001234",
  externalIds: { listingId: "1706001234", sku: "MAS-TEE-001" },
};

const API = "https://api.etsy.com/v3/application";

describe("Etsy OAuth", () => {
  it("builds a PKCE consent URL whose challenge is the SHA-256 of a verifier derived from the state", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({
      workspaceId: "ws-1" as WorkspaceId,
      state: "st4te",
      redirectUri: "https://mastorehq.com/connect/etsy/callback",
    });
    expect(url.origin + url.pathname).toBe("https://www.etsy.com/oauth/connect");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("1aa2bb33c44d55eeeeee6fff");
    expect(url.searchParams.get("redirect_uri")).toBe("https://mastorehq.com/connect/etsy/callback");
    expect(url.searchParams.get("state")).toBe("st4te");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("shops_r shops_w listings_r listings_w listings_d transactions_r");
    const verifier = createHmac("sha256", PKCE_SECRET).update("etsy-pkce:st4te").digest("base64url");
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("exchanges the code with the matching verifier and keeps the user id from the token prefix", async () => {
    const { c, calls } = connector({ "POST /v3/public/oauth/token": () => json(fixture("token.json")) });
    const res = await c.exchangeAuthCode({
      code: "c0de",
      redirectUri: "https://mastorehq.com/connect/etsy/callback",
      params: { code: "c0de", state: "st4te" },
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken.startsWith("12345678.")).toBe(true);
    expect(res.value.refreshToken?.startsWith("12345678.")).toBe(true);
    expect(res.value.expiresAt).toBe(new Date(NOW.getTime() + 3600 * 1000).toISOString());
    expect(res.value.extra?.userId).toBe("12345678");
    const form = new URLSearchParams(calls[0]?.body);
    expect(calls[0]?.url).toBe("https://api.etsy.com/v3/public/oauth/token");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("client_id")).toBe("1aa2bb33c44d55eeeeee6fff");
    expect(form.get("code_verifier")).toBe(
      createHmac("sha256", PKCE_SECRET).update("etsy-pkce:st4te").digest("base64url"),
    );
    expect(form.has("client_secret")).toBe(false);
  });

  it("refuses to exchange without a state, since the verifier cannot be rebuilt", async () => {
    const { c, calls } = connector({});
    const res = await c.exchangeAuthCode({ code: "c0de", redirectUri: "x" });
    expect(res.kind).toBe("terminal");
    expect(calls.length).toBe(0);
  });

  it("refreshes and adopts the rotated refresh token", async () => {
    const rotated = JSON.parse(fixture("token.json"));
    rotated.refresh_token = "12345678.rotated";
    const { c, calls } = connector({ "POST /v3/public/oauth/token": () => json(JSON.stringify(rotated)) });
    const res = await c.refreshCredentials(account.credentials);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.refreshToken).toBe("12345678.rotated");
    expect(res.value.extra?.userId).toBe("12345678");
    expect(new URLSearchParams(calls[0]?.body).get("grant_type")).toBe("refresh_token");
  });

  it("maps invalid_grant to auth_revoked", async () => {
    const { c } = connector({
      "POST /v3/public/oauth/token": () =>
        json(JSON.stringify({ error: "invalid_grant", error_description: "expired" }), 400),
    });
    expect((await c.refreshCredentials(account.credentials)).kind).toBe("auth_revoked");
  });

  it("identifies the shop from /users/me and the shop name, sending keystring:secret in x-api-key", async () => {
    const { c, calls } = connector({
      "GET /v3/application/users/me": () => json(fixture("me.json")),
      "GET /v3/application/shops/44556677": () => json(fixture("shop.json")),
    });
    const res = await c.identify(account.credentials);
    expect(res).toEqual({
      kind: "ok",
      value: { externalAccountId: SHOP, displayName: "MastoreVintage", marketplace: "ETSY_GB" },
    });
    expect(calls[0]?.headers["x-api-key"]).toBe("1aa2bb33c44d55eeeeee6fff:a1b2c3d4e5");
    expect(calls[0]?.headers.authorization).toBe("Bearer 12345678.access");
  });

  it("identify maps 401 to auth_revoked and 503 to retryable", async () => {
    const a = connector({ "GET /v3/application/users/me": () => json("{}", 401) });
    expect((await a.c.identify(account.credentials)).kind).toBe("auth_revoked");
    const b = connector({ "GET /v3/application/users/me": () => json("{}", 503) });
    expect((await b.c.identify(account.credentials)).kind).toBe("retryable");
  });
});

describe("Etsy stock and price", () => {
  it("pushStock rewrites the inventory keeping SKU and price, then leaves an active listing alone", async () => {
    const { c, calls } = connector({
      "GET /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "GET /v3/application/listings/1706001234?": () => json(fixture("listing.json")),
    });
    const res = await c.pushStock(account, tee, 3);
    expect(res).toEqual({ kind: "ok", value: undefined });
    const put = calls.find((r) => r.method === "PUT");
    expect(put?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      products: [
        {
          sku: "MAS-TEE-001",
          property_values: [],
          offerings: [{ price: 12.5, quantity: 3, is_enabled: true, readiness_state_id: 1524784151988 }],
        },
      ],
      price_on_property: [],
      quantity_on_property: [],
      sku_on_property: [],
    });
    expect(calls.some((r) => r.method === "PATCH")).toBe(false);
  });

  it("pushStock reactivates a sold-out or deactivated listing when stock returns", async () => {
    const soldOut = { ...JSON.parse(fixture("listing.json")), state: "sold_out" };
    const { c, calls } = connector({
      "GET /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "GET /v3/application/listings/1706001234?": () => json(JSON.stringify(soldOut)),
      "PATCH /v3/application/shops/44556677/listings/1706001234": () => json(fixture("listing.json")),
    });
    expect((await c.pushStock(account, tee, 2)).kind).toBe("ok");
    const patch = calls.find((r) => r.method === "PATCH");
    expect(new URLSearchParams(patch?.body).get("state")).toBe("active");
  });

  it("pushStock to zero deactivates instead of writing a zero quantity", async () => {
    const { c, calls } = connector({
      "PATCH /v3/application/shops/44556677/listings/1706001234": () => json(fixture("listing.json")),
    });
    expect((await c.pushStock(account, tee, 0)).kind).toBe("ok");
    expect(calls.length).toBe(1);
    expect(new URLSearchParams(calls[0]?.body).get("state")).toBe("inactive");
  });

  it("pushPrice writes the price as a decimal on every offering", async () => {
    const { c, calls } = connector({
      "GET /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
    });
    expect((await c.pushPrice(account, tee, 1999)).kind).toBe("ok");
    const put = calls.find((r) => r.method === "PUT");
    expect(JSON.parse(put?.body ?? "{}").products[0].offerings[0]).toEqual({
      price: 19.99,
      quantity: 4,
      is_enabled: true,
      readiness_state_id: 1524784151988,
    });
  });

  it("maps 429 with retry-after, 401, 404, 403 and 500", async () => {
    const at = (status: number, body = "{}", headers: Record<string, string> = {}) =>
      connector({ "GET /v3/application/listings/1706001234/inventory": () => json(body, status, headers) });
    expect(await at(429, "{}", { "retry-after": "7" }).c.pushPrice(account, tee, 1)).toEqual({
      kind: "rate_limited",
      retryAfterMs: 7000,
    });
    expect((await at(401).c.pushPrice(account, tee, 1)).kind).toBe("auth_revoked");
    const nf = await at(404, JSON.stringify({ error: "Listing not found" })).c.pushPrice(account, tee, 1);
    expect(nf.kind).toBe("terminal");
    if (nf.kind === "terminal") {
      expect(nf.code).toBe("etsy.not_found");
      expect(nf.messageForSeller).toBe("Listing not found");
    }
    expect((await at(403).c.pushPrice(account, tee, 1)).kind).toBe("terminal");
    expect((await at(500).c.pushPrice(account, tee, 1)).kind).toBe("retryable");
  });

  it("delist deactivates and treats not-found as done", async () => {
    const { c, calls } = connector({
      "PATCH /v3/application/shops/44556677/listings/1706001234": () => json(fixture("listing.json")),
    });
    expect((await c.delist(account, tee)).kind).toBe("ok");
    expect(new URLSearchParams(calls[0]?.body).get("state")).toBe("inactive");
    const gone = connector({
      "PATCH /v3/application/shops/44556677/listings/1706001234": () =>
        json(JSON.stringify({ error: "not found" }), 404),
    });
    expect((await gone.c.delist(account, tee)).kind).toBe("ok");
  });
});

describe("Etsy listing creation and edits", () => {
  const draft = {
    sku: "MAS-TEE-001",
    title: "Vintage 90s Navy Tee, Medium",
    description: "Worn twice, no marks.",
    priceMinor: 1250,
    quantity: 5,
    condition: "used_very_good",
    photoUrls: ["https://cdn.example.com/tee.jpg"],
    brand: "Mastore",
    attributes: { etsy_taxonomy_id: "1207", etsy_who_made: "someone_else" },
  };

  it("creates a draft with the shop's delivery profile and return policy, sets the SKU, uploads photos, activates", async () => {
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () =>
        json(
          JSON.stringify({
            count: 1,
            results: [
              {
                readiness_state_id: 550033,
                readiness_state: "ready_to_ship",
                min_processing_days: 1,
                max_processing_days: 3,
                processing_days_display_label: "1-3 days",
              },
            ],
          }),
        ),
      "POST /v3/application/shops/44556677/listings": () => json(fixture("listing_draft_created.json"), 201),
      "GET /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "GET /tee.jpg": () => new Response("jpegbytes", { status: 200 }),
      "POST /v3/application/shops/44556677/listings/1706009999/images": () => json("{}", 201),
      "PATCH /v3/application/shops/44556677/listings/1706009999": () => json(fixture("listing.json")),
    });
    const res = await c.createListing(account, draft);
    expect(res).toEqual({
      kind: "ok",
      value: { externalListingId: "1706009999", externalIds: { listingId: "1706009999", sku: "MAS-TEE-001" } },
    });
    const create = calls.find((r) => r.method === "POST" && r.url.endsWith("/listings"));
    const form = new URLSearchParams(create?.body);
    expect(create?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(form.get("quantity")).toBe("5");
    expect(form.get("title")).toBe("Vintage 90s Navy Tee, Medium");
    expect(form.get("price")).toBe("12.5");
    expect(form.get("who_made")).toBe("someone_else");
    expect(form.get("when_made")).toBe("before_2007");
    expect(form.get("taxonomy_id")).toBe("1207");
    expect(form.get("shipping_profile_id")).toBe("220011");
    expect(form.get("return_policy_id")).toBe("330022");
    expect(form.get("readiness_state_id")).toBe("550033");
    expect(form.get("type")).toBe("physical");
    expect(form.get("is_supply")).toBe("false");
    expect(form.getAll("tags")).toEqual(["Mastore"]);
    const inv = calls.find((r) => r.method === "PUT");
    expect(JSON.parse(inv?.body ?? "{}").products[0].sku).toBe("MAS-TEE-001");
    expect(JSON.parse(inv?.body ?? "{}").products[0].offerings[0].quantity).toBe(5);
    // Etsy refuses an offering without it ("All offerings need readiness state", 20 Oct 2026).
    expect(JSON.parse(inv?.body ?? "{}").products[0].offerings[0].readiness_state_id).toBe(1524784151988);
    const image = calls.find((r) => r.method === "POST" && r.url.endsWith("/images"));
    expect(image?.formData?.get("rank")).toBe("1");
    expect(image?.formData?.get("image")).toBeInstanceOf(Blob);
    const activate = calls.find((r) => r.method === "PATCH");
    expect(new URLSearchParams(activate?.body).get("state")).toBe("active");
  });

  it("a shop with no processing profile gets one made for the dispatch time the seller chose", async () => {
    // Etsy, 20 Oct 2026: "A readiness_state_id is required for physical listings." A new shop has none.
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () => json('{"count":0,"results":[]}'),
      "POST /v3/application/shops/44556677/readiness-state-definitions": () =>
        json(
          JSON.stringify({
            readiness_state_id: 770044,
            readiness_state: "ready_to_ship",
            min_processing_time: 1,
            max_processing_time: 2,
          }),
          201,
        ),
      "POST /v3/application/shops/44556677/listings": () => json(fixture("listing_draft_created.json"), 201),
      "GET /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "GET /tee.jpg": () => new Response("jpegbytes", { status: 200 }),
      "POST /v3/application/shops/44556677/listings/1706009999/images": () => json("{}", 201),
      "PATCH /v3/application/shops/44556677/listings/1706009999": () => json(fixture("listing.json")),
    });
    const withDispatch = { ...draft, attributes: { ...draft.attributes, etsy_dispatch: "1-2" } };
    expect((await c.createListing(account, withDispatch)).kind).toBe("ok");
    const made = calls.find((r) => r.method === "POST" && r.url.endsWith("/readiness-state-definitions"));
    expect(Object.fromEntries(new URLSearchParams(made?.body))).toEqual({
      readiness_state: "ready_to_ship",
      min_processing_time: "1",
      max_processing_time: "2",
      processing_time_unit: "days",
    });
    const create = calls.find((r) => r.method === "POST" && r.url.endsWith("/listings"));
    expect(new URLSearchParams(create?.body).get("readiness_state_id")).toBe("770044");
  });

  it("without permission to make a processing profile, the seller is told exactly what to make on Etsy", async () => {
    // Etsy, 20 Oct 2026, a shop connected before Mastore asked for shops_w.
    const { c } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () => json('{"count":0,"results":[]}'),
      "POST /v3/application/shops/44556677/readiness-state-definitions": () =>
        json('{"error":"Access token lacks scope for this request (requires scope: shops_w)."}', 403),
    });
    const r = await c.createListing(account, { ...draft, attributes: { ...draft.attributes, etsy_dispatch: "1-2" } });
    expect(r).toEqual({
      kind: "terminal",
      code: "etsy.processing.no_permission",
      messageForSeller: expect.stringContaining("choose ready to dispatch in 1 to 2 days"),
    });
  });

  it("a step that fails after the draft exists takes the draft away, so trying again leaves no duplicate", async () => {
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () =>
        json(
          JSON.stringify({
            count: 1,
            results: [
              {
                readiness_state_id: 550033,
                readiness_state: "ready_to_ship",
                min_processing_days: 1,
                max_processing_days: 3,
              },
            ],
          }),
        ),
      "POST /v3/application/shops/44556677/listings": () => json(fixture("listing_draft_created.json"), 201),
      "GET /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706009999/inventory": () =>
        json('{"error":"All offerings need readiness state"}', 400),
      "DELETE /v3/application/listings/1706009999": () => new Response(null, { status: 204 }),
    });
    const r = await c.createListing(account, draft);
    expect(r).toMatchObject({ kind: "terminal", messageForSeller: "All offerings need readiness state" });
    expect(calls.some((x) => x.method === "DELETE" && x.url.endsWith("/listings/1706009999"))).toBe(true);
  });

  it("a new item defaults to when_made 2020_2026 and honours explicit Etsy hints", async () => {
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () =>
        json(
          JSON.stringify({
            count: 1,
            results: [
              {
                readiness_state_id: 550033,
                readiness_state: "ready_to_ship",
                min_processing_days: 1,
                max_processing_days: 3,
                processing_days_display_label: "1-3 days",
              },
            ],
          }),
        ),
      "POST /v3/application/shops/44556677/listings": () => json(fixture("listing_draft_created.json"), 201),
      "GET /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706009999/inventory": () => json(fixture("inventory.json")),
      "PATCH /v3/application/shops/44556677/listings/1706009999": () => json(fixture("listing.json")),
    });
    await c.createListing(account, {
      ...draft,
      condition: "new",
      photoUrls: [],
      channelHints: { etsy: { whoMade: "i_did", etsyIsSupply: "true" } },
    });
    const form = new URLSearchParams(calls.find((r) => r.method === "POST")?.body);
    expect(form.get("when_made")).toBe("2020_2026");
    expect(form.get("who_made")).toBe("i_did");
    expect(form.get("is_supply")).toBe("true");
  });

  it("refuses to guess who made the item", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, { ...draft, attributes: { etsy_taxonomy_id: "1207" } });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("etsy.needs_who_made");
    expect(calls.length).toBe(0);
  });

  it("refuses without a category, and explains a shop with no delivery profile", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, { ...draft, attributes: {} });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("etsy.needs_taxonomy");
    expect(calls.length).toBe(0);
    const none = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(JSON.stringify({ count: 0, results: [] })),
    });
    const r2 = await none.c.createListing(account, draft);
    expect(r2.kind).toBe("terminal");
    if (r2.kind === "terminal") expect(r2.code).toBe("etsy.no_shipping_profile");
  });

  it("surfaces Etsy's own rejection message", async () => {
    const { c } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () =>
        json(
          JSON.stringify({
            count: 1,
            results: [
              {
                readiness_state_id: 550033,
                readiness_state: "ready_to_ship",
                min_processing_days: 1,
                max_processing_days: 3,
                processing_days_display_label: "1-3 days",
              },
            ],
          }),
        ),
      "POST /v3/application/shops/44556677/listings": () =>
        json(JSON.stringify({ error: "taxonomy_id: This is not a leaf category." }), 400),
    });
    const res = await c.createListing(account, draft);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.messageForSeller).toBe("taxonomy_id: This is not a leaf category.");
  });

  it("updateListing patches title and description, rewrites the price, and replaces photos", async () => {
    const { c, calls } = connector({
      "PATCH /v3/application/shops/44556677/listings/1706001234": () => json(fixture("listing.json")),
      "GET /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "PUT /v3/application/listings/1706001234/inventory": () => json(fixture("inventory.json")),
      "GET /a.jpg": () => new Response("a", { status: 200 }),
      "POST /v3/application/shops/44556677/listings/1706001234/images": () => json("{}", 201),
    });
    const res = await c.updateListing(account, tee, {
      title: "Vintage 90s Navy Tee v2",
      description: "Fresh description",
      priceMinor: 1399,
      photoUrls: ["https://cdn.example.com/a.jpg"],
    });
    expect(res.kind).toBe("ok");
    const patch = new URLSearchParams(calls.find((r) => r.method === "PATCH")?.body);
    expect(patch.get("title")).toBe("Vintage 90s Navy Tee v2");
    expect(patch.get("description")).toBe("Fresh description");
    expect(JSON.parse(calls.find((r) => r.method === "PUT")?.body ?? "{}").products[0].offerings[0].price).toBe(13.99);
    expect(calls.some((r) => r.url.endsWith("/images"))).toBe(true);
  });

  it("updateListing with nothing to change makes no call", async () => {
    const { c, calls } = connector({});
    expect((await c.updateListing(account, tee, {})).kind).toBe("ok");
    expect(calls.length).toBe(0);
  });
});

describe("Etsy listing reads", () => {
  it("snapshotListing reads quantity, price and title, and maps inactive or missing to ended", async () => {
    const { c, calls } = connector({ "GET /v3/application/listings/1706001234?": () => json(fixture("listing.json")) });
    expect(await c.snapshotListing(account, tee)).toEqual({
      kind: "ok",
      value: { available: 4, priceMinor: 1250, title: "Vintage 90s Navy Tee, Medium", status: "active" },
    });
    expect(new URL(calls[0]?.url ?? "").searchParams.get("includes")).toBe("Images");
    const inactive = connector({
      "GET /v3/application/listings/1706001234?": () =>
        json(JSON.stringify({ ...JSON.parse(fixture("listing.json")), state: "inactive" })),
    });
    const r = await inactive.c.snapshotListing(account, tee);
    if (r.kind === "ok") expect(r.value.status).toBe("ended");
    const gone = connector({ "GET /v3/application/listings/1706001234?": () => json("{}", 404) });
    const g = await gone.c.snapshotListing(account, tee);
    if (g.kind === "ok") expect(g.value.status).toBe("ended");
  });

  it("listRemoteListings pages the shop's listings with inventory and images, mapping sold_out as active with 0", async () => {
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/listings?": () => json(fixture("shop_listings.json")),
    });
    const res = await c.listRemoteListings(account);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.items).toEqual([
      {
        externalListingId: "1706001234",
        externalIds: { listingId: "1706001234", sku: "MAS-TEE-001" },
        title: "Vintage 90s Navy Tee, Medium",
        sku: "MAS-TEE-001",
        quantity: 4,
        price: { amountMinor: 1250, currency: "GBP" },
        status: "active",
        photoUrls: ["https://i.etsystatic.com/tee-full.jpg"],
      },
      {
        externalListingId: "1706005678",
        externalIds: { listingId: "1706005678", sku: "MAS-A2102D" },
        title: "Vintage Trainers UK 9",
        sku: "MAS-A2102D",
        quantity: 0,
        price: { amountMinor: 4000, currency: "GBP" },
        status: "active",
        photoUrls: [],
      },
    ]);
    expect(res.value.nextCursor).toBeUndefined();
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("includes")).toBe("Images");
    expect(u.searchParams.get("limit")).toBe("100");
  });

  it("pullListingQuantities reads up to 100 listings per request and treats one Etsy leaves out as zero", async () => {
    const one = JSON.parse(fixture("listing.json"));
    const { c, calls } = connector({
      "GET /v3/application/listings/batch?": () => json(JSON.stringify({ count: 1, results: [one] })),
    });
    const res = await c.pullListingQuantities(account, [
      tee,
      { channelListingId: "cl-2", externalListingId: "999", externalIds: {} },
    ]);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]?.url ?? "").searchParams.get("listing_ids")).toBe("1706001234,999");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok")
      expect([...res.value.entries()]).toEqual([
        ["1706001234", 4],
        ["999", 0],
      ]);
  });
});

describe("Etsy shop readiness before publishing", () => {
  it("a brand-new shop is told everything Etsy needs at once, with where to set each up", async () => {
    // A new shop, 20 Oct 2026: no delivery profile, no return policy, no processing profile.
    const none = () => json('{"count":0,"results":[]}');
    const empty = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": none,
      "GET /v3/application/shops/44556677/policies/return": none,
      "GET /v3/application/shops/44556677/readiness-state-definitions": none,
    });
    const items = await empty.c.shopReadiness(account);
    expect(items.kind === "ok" && items.value.map((i) => [i.key, i.ok])).toEqual([
      ["delivery_profile", false],
      ["return_policy", false],
      ["processing_profile", false],
    ]);
    const r = await empty.c.listingRestriction(account);
    expect(r.kind === "ok" && r.value?.badge).toBe("Needs shop setup");
    expect(r.kind === "ok" && r.value?.message).toMatch(/^Etsy needs 3 things set up on your shop/);

    // Only the return policy missing (Etsy: "There was a problem with /return/policy: cannot be null").
    const noReturns = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": none,
      "GET /v3/application/shops/44556677/readiness-state-definitions": () => json('{"count":1,"results":[{}]}'),
    });
    const nr = await noReturns.c.listingRestriction(account);
    expect(nr.kind === "ok" && nr.value?.badge).toBe("Needs return policy");

    const ready = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () => json('{"count":1,"results":[{}]}'),
    });
    expect(await ready.c.listingRestriction(account)).toEqual({ kind: "ok", value: null });
  });

  it("with permission to make one, a missing processing profile is not a blocker: Mastore makes it", async () => {
    const withShopsW = { ...account, credentials: { ...account.credentials, scopes: ["shops_w"] } };
    const { c } = connector({
      "GET /v3/application/shops/44556677/shipping-profiles": () => json(fixture("shipping_profiles.json")),
      "GET /v3/application/shops/44556677/policies/return": () => json(fixture("return_policies.json")),
      "GET /v3/application/shops/44556677/readiness-state-definitions": () => json('{"count":0,"results":[]}'),
    });
    expect(await c.listingRestriction(withShopsW)).toEqual({ kind: "ok", value: null });
  });
});

describe("Etsy orders", () => {
  it("pullOrders maps paid receipts to sales in pence per unit and cancelled ones to cancellations, keyed by transaction", async () => {
    const { c, calls } = connector({
      "GET /v3/application/shops/44556677/receipts?": () => json(fixture("receipts.json")),
    });
    const res = await c.pullOrders(account, "2026-09-26T09:00:00.000Z");
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "3300112233",
        externalLineId: "4400112233",
        externalListingId: "1706001234",
        quantity: 2,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: new Date(1790420405 * 1000).toISOString(),
      },
      {
        type: "cancellation",
        externalOrderId: "3300445566",
        externalLineId: "4400445566",
        quantity: 1,
        occurredAt: new Date(1790408000 * 1000).toISOString(),
      },
    ]);
    expect(res.value.nextCursor).toBeUndefined();
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("min_last_modified")).toBe(
      String(Math.floor(Date.parse("2026-09-26T09:00:00.000Z") / 1000)),
    );
    expect(u.searchParams.get("sort_on")).toBe("updated");
  });

  it("pullOrder fetches one receipt by id", async () => {
    const { c } = connector({
      "GET /v3/application/shops/44556677/receipts/3300112233": () => json(fixture("receipt.json")),
    });
    const res = await c.pullOrder(account, "3300112233");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value[0]?.type).toBe("sale");
  });
});

describe("Etsy webhooks", () => {
  const body = fixture("webhook_order_paid.json");
  const ts = String(Math.floor(NOW.getTime() / 1000) - 30);
  const headersFor = (sig: string) => ({
    "webhook-id": "msg_01ABC",
    "webhook-timestamp": ts,
    "webhook-signature": sig,
  });

  it("verifies id.timestamp.body HMAC with the decoded whsec secret, routes by shop and names the receipt", async () => {
    const { c } = connector({});
    const sig = signWebhook(WEBHOOK_SECRET, "msg_01ABC", ts, body);
    const res = await c.verifyWebhook({ headers: headersFor(`v1,${sig}`), rawBody: body, url: "" });
    expect(res).toEqual({
      valid: true,
      externalEventId: "msg_01ABC",
      topic: "order.paid",
      externalAccountId: SHOP,
      externalOrderId: "3300112233",
    });
    const bare = await c.verifyWebhook({ headers: headersFor(sig), rawBody: body, url: "" });
    expect(bare.valid).toBe(true);
  });

  it("rejects a wrong signature, a stale timestamp, and everything without a configured secret", async () => {
    const { c } = connector({});
    expect((await c.verifyWebhook({ headers: headersFor("v1,AAAA"), rawBody: body, url: "" })).valid).toBe(false);
    const old = String(Math.floor(NOW.getTime() / 1000) - 3600);
    const sigOld = signWebhook(WEBHOOK_SECRET, "msg_01ABC", old, body);
    expect(
      (
        await c.verifyWebhook({
          headers: { "webhook-id": "msg_01ABC", "webhook-timestamp": old, "webhook-signature": sigOld },
          rawBody: body,
          url: "",
        })
      ).valid,
    ).toBe(false);
    const none = connector({}, { webhookSecret: undefined });
    const sig = signWebhook(WEBHOOK_SECRET, "msg_01ABC", ts, body);
    expect((await none.c.verifyWebhook({ headers: headersFor(sig), rawBody: body, url: "" })).valid).toBe(false);
  });

  it("parseInbound yields nothing: the receipt is fetched by id", async () => {
    const { c } = connector({});
    expect(await c.parseInbound()).toEqual([]);
  });
});

describe("Etsy misc", () => {
  it("healthCheck reads the shop", async () => {
    const { c, calls } = connector({ "GET /v3/application/shops/44556677": () => json(fixture("shop.json")) });
    expect((await c.healthCheck(account)).ok).toBe(true);
    expect(calls[0]?.url).toBe(`${API}/shops/44556677`);
  });
});
