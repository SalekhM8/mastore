import { readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { AmazonConnector, signBody } from "@/connectors/amazon";
import { parseReturnsReport } from "@/connectors/amazon/reports";
import type { AccountContext, ListingRef } from "@/connectors/contract";
import type { WorkspaceId } from "@/domain/channels/types";

const FIXTURES = path.resolve(__dirname, "../../../src/connectors/amazon/fixtures");
const fixture = (name: string) => readFileSync(path.join(FIXTURES, name), "utf8");

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}
type Route = (req: Recorded) => Response | Promise<Response>;

/** A fake fetch keyed on "METHOD path-prefix". Records every request for assertions. */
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
        JSON.stringify({ errors: [{ code: "NoRoute", message: `no route for ${method} ${u.pathname}` }] }),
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

const NOW = new Date("2026-09-26T10:00:00.000Z");
const SELLER = "A3TH9S8BH6GOGM";
const MP = "A1F83G8C2ARO7P";
const SECRET = "forward-secret-that-is-at-least-32-characters-long";

function connector(
  routes: Record<string, Route>,
  extra: Partial<ConstructorParameters<typeof AmazonConnector>[0]> = {},
) {
  const f = fakeFetch(routes);
  const c = new AmazonConnector({
    clientId: "amzn1.application-oa2-client.test",
    clientSecret: "amzn1.oa2-cs.v1.test-secret",
    appId: "amzn1.sp.solution.test-app",
    env: "sandbox",
    draft: true,
    forwardSecret: SECRET,
    fetch: f.fetch,
    now: () => NOW,
    ...extra,
  });
  return { c, calls: f.calls };
}

const account: AccountContext = {
  workspaceId: "ws-1" as WorkspaceId,
  channelAccountId: "ca-1",
  externalAccountId: SELLER,
  marketplace: MP,
  credentials: { accessToken: "Atza|access", refreshToken: "Atzr|refresh", scopes: [], extra: { sellerId: SELLER } },
  settings: {},
};

const tee: ListingRef = {
  channelListingId: "cl-1",
  externalListingId: "MAS-TEE-001",
  externalIds: { sku: "MAS-TEE-001", asin: "B08N5WRWNW", productType: "SHIRT" },
};

const ITEM = `/listings/2021-08-01/items/${SELLER}/MAS-TEE-001`;

describe("Amazon OAuth", () => {
  it("builds a Seller Central UK consent URL with the app id, state and version=beta while draft", () => {
    const { c } = connector({});
    const url = c.buildAuthorizeUrl({ workspaceId: "ws-1" as WorkspaceId, state: "st4te", redirectUri: "ignored" });
    expect(url.origin).toBe("https://sellercentral.amazon.co.uk");
    expect(url.pathname).toBe("/apps/authorize/consent");
    expect(url.searchParams.get("application_id")).toBe("amzn1.sp.solution.test-app");
    expect(url.searchParams.get("state")).toBe("st4te");
    expect(url.searchParams.get("version")).toBe("beta");
    const live = connector({}, { draft: false });
    expect(
      live.c
        .buildAuthorizeUrl({ workspaceId: "ws-1" as WorkspaceId, state: "s", redirectUri: "" })
        .searchParams.has("version"),
    ).toBe(false);
  });

  it("exchanges spapi_oauth_code at LWA with client id and secret in the form, keeping the seller id", async () => {
    const { c, calls } = connector({ "POST /auth/o2/token": () => json(fixture("token.json")) });
    const res = await c.exchangeAuthCode({
      code: "ANmzpzXRfwsLIfHqLgSA",
      redirectUri: "https://mastorehq.com/connect/amazon/callback",
      params: { spapi_oauth_code: "ANmzpzXRfwsLIfHqLgSA", selling_partner_id: SELLER, state: "x" },
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken).toBe("Atza|IQEBLjAsAhRmHjNgHpi0U-Dme37rR6CuUpSRACCESS");
    expect(res.value.refreshToken).toBe("Atzr|IQEBLzAtAhRPpMJxdwVz2Nn6f2y-tpJX2DeXREFRESH");
    expect(res.value.expiresAt).toBe(new Date(NOW.getTime() + 3600 * 1000).toISOString());
    expect(res.value.extra?.sellerId).toBe(SELLER);
    const req = calls[0];
    expect(req?.url).toBe("https://api.amazon.com/auth/o2/token");
    const form = new URLSearchParams(req?.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("ANmzpzXRfwsLIfHqLgSA");
    expect(form.get("redirect_uri")).toBe("https://mastorehq.com/connect/amazon/callback");
    expect(form.get("client_id")).toBe("amzn1.application-oa2-client.test");
    expect(form.get("client_secret")).toBe("amzn1.oa2-cs.v1.test-secret");
    expect(req?.headers.authorization).toBeUndefined();
  });

  it("refreshes with the refresh token, keeps it and the seller id when Amazon omits them", async () => {
    const { c, calls } = connector({
      "POST /auth/o2/token": () =>
        json(JSON.stringify({ access_token: "Atza|new", token_type: "bearer", expires_in: 3600 })),
    });
    const res = await c.refreshCredentials(account.credentials);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.accessToken).toBe("Atza|new");
    expect(res.value.refreshToken).toBe("Atzr|refresh");
    expect(res.value.extra?.sellerId).toBe(SELLER);
    expect(new URLSearchParams(calls[0]?.body).get("grant_type")).toBe("refresh_token");
  });

  it("maps invalid_grant to auth_revoked", async () => {
    const { c } = connector({
      "POST /auth/o2/token": () => json(JSON.stringify({ error: "invalid_grant", error_description: "expired" }), 400),
    });
    expect((await c.refreshCredentials(account.credentials)).kind).toBe("auth_revoked");
  });

  it("identifies the seller with one UK listings search (Product Listing role), never the Sellers API", async () => {
    const { c, calls } = connector({
      [`GET /listings/2021-08-01/items/${SELLER}`]: () => json(JSON.stringify({ numberOfResults: 0, items: [] })),
    });
    const res = await c.identify(account.credentials);
    expect(res).toEqual({
      kind: "ok",
      value: { externalAccountId: SELLER, displayName: "amazon.co.uk", marketplace: MP },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      `https://sandbox.sellingpartnerapi-eu.amazon.com/listings/2021-08-01/items/${SELLER}?marketplaceIds=${MP}&pageSize=1`,
    );
    expect(calls[0]?.headers["x-amz-access-token"]).toBe("Atza|access");
  });

  it("passes on Amazon's own reason when the UK check is refused, and refuses a missing seller id", async () => {
    const de = connector({
      [`GET /listings/2021-08-01/items/${SELLER}`]: () =>
        json(JSON.stringify({ errors: [{ code: "InvalidInput", message: "Not registered in marketplace" }] }), 400),
    });
    const r = await de.c.identify(account.credentials);
    expect(r.kind).toBe("terminal");
    if (r.kind === "terminal") expect(r.messageForSeller).toContain("Not registered in marketplace");
    const none = connector({});
    const n = await none.c.identify({ accessToken: "t", scopes: [] });
    expect(n.kind).toBe("terminal");
    if (n.kind === "terminal") expect(n.code).toBe("amazon.identity.no_seller_id");
  });

  it("identify maps 401 to auth_revoked and 503 to retryable", async () => {
    const a = connector({ [`GET /listings/2021-08-01/items/${SELLER}`]: () => json("{}", 401) });
    expect((await a.c.identify(account.credentials)).kind).toBe("auth_revoked");
    const b = connector({ [`GET /listings/2021-08-01/items/${SELLER}`]: () => json("{}", 503) });
    expect((await b.c.identify(account.credentials)).kind).toBe("retryable");
  });
});

describe("Amazon listing pushes", () => {
  it("pushStock patches fulfillment_availability for the DEFAULT channel with the product type", async () => {
    const { c, calls } = connector({ [`PATCH ${ITEM}`]: () => json(fixture("submission_accepted.json")) });
    const res = await c.pushStock(account, tee, 3);
    expect(res).toEqual({ kind: "ok", value: undefined });
    const req = calls[0];
    expect(req?.url).toBe(
      `https://sandbox.sellingpartnerapi-eu.amazon.com${ITEM}?marketplaceIds=${MP}&issueLocale=en_GB&includedData=issues`,
    );
    expect(req?.headers["x-amz-access-token"]).toBe("Atza|access");
    expect(JSON.parse(req?.body ?? "{}")).toEqual({
      productType: "SHIRT",
      patches: [
        {
          op: "replace",
          path: "/attributes/fulfillment_availability",
          value: [{ fulfillment_channel_code: "DEFAULT", quantity: 3 }],
        },
      ],
    });
  });

  it("pushPrice patches purchasable_offer in GBP as a decimal number", async () => {
    const { c, calls } = connector({ [`PATCH ${ITEM}`]: () => json(fixture("submission_accepted.json")) });
    expect((await c.pushPrice(account, tee, 2499)).kind).toBe("ok");
    expect(JSON.parse(calls[0]?.body ?? "{}").patches[0]).toEqual({
      op: "replace",
      path: "/attributes/purchasable_offer",
      value: [{ marketplace_id: MP, currency: "GBP", our_price: [{ schedule: [{ value_with_tax: 24.99 }] }] }],
    });
  });

  it("surfaces Amazon's own issue messages when a submission is INVALID", async () => {
    const { c } = connector({ [`PATCH ${ITEM}`]: () => json(fixture("submission_invalid.json")) });
    const res = await c.pushStock(account, tee, 3);
    expect(res.kind).toBe("terminal");
    if (res.kind !== "terminal") return;
    expect(res.code).toBe("amazon.listing.90220");
    expect(res.messageForSeller).toBe("'condition_type' is required but not supplied.");
  });

  it("maps 429 to rate_limited, 401 to auth_revoked, 403 Unauthorized to auth_revoked, 500 to retryable", async () => {
    const r429 = connector({ [`PATCH ${ITEM}`]: () => json("{}", 429, { "retry-after": "3" }) });
    expect(await r429.c.pushStock(account, tee, 1)).toEqual({ kind: "rate_limited", retryAfterMs: 3000 });
    const r401 = connector({ [`PATCH ${ITEM}`]: () => json("{}", 401) });
    expect((await r401.c.pushStock(account, tee, 1)).kind).toBe("auth_revoked");
    const r403 = connector({
      [`PATCH ${ITEM}`]: () =>
        json(JSON.stringify({ errors: [{ code: "Unauthorized", message: "Access denied" }] }), 403),
    });
    expect((await r403.c.pushStock(account, tee, 1)).kind).toBe("auth_revoked");
    const r500 = connector({ [`PATCH ${ITEM}`]: () => json("{}", 500) });
    expect((await r500.c.pushStock(account, tee, 1)).kind).toBe("retryable");
    const thrown = connector({
      [`PATCH ${ITEM}`]: () => {
        throw new Error("ECONNRESET");
      },
    });
    expect((await thrown.c.pushStock(account, tee, 1)).kind).toBe("retryable");
  });

  it("maps 404 to terminal amazon.not_found with Amazon's message", async () => {
    const { c } = connector({
      [`PATCH ${ITEM}`]: () => json(JSON.stringify({ errors: [{ code: "NotFound", message: "SKU not found." }] }), 404),
    });
    const res = await c.pushStock(account, tee, 1);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") {
      expect(res.code).toBe("amazon.not_found");
      expect(res.messageForSeller).toBe("SKU not found.");
    }
  });

  it("delist deletes the listing and treats an already-deleted listing as success", async () => {
    const { c, calls } = connector({ [`DELETE ${ITEM}`]: () => json(fixture("submission_accepted.json")) });
    expect((await c.delist(account, tee)).kind).toBe("ok");
    expect(calls[0]?.method).toBe("DELETE");
    expect(calls[0]?.url).toContain(`marketplaceIds=${MP}`);
    const gone = connector({ [`DELETE ${ITEM}`]: () => json("{}", 404) });
    expect((await gone.c.delist(account, tee)).kind).toBe("ok");
  });

  it("refuses to push for an account with no seller id on record", async () => {
    const { c } = connector({});
    const res = await c.pushStock(
      { ...account, externalAccountId: "", credentials: { accessToken: "t", scopes: [] } },
      tee,
      1,
    );
    expect(res.kind).toBe("auth_revoked");
  });
});

describe("Amazon listing creation", () => {
  const draft = {
    sku: "MAS-TEE-001",
    title: "Mastore Test Tee",
    description: "Worn twice, no marks.",
    priceMinor: 1250,
    quantity: 5,
    condition: "used_very_good",
    photoUrls: ["https://example.com/tee.jpg"],
  };

  it("puts an offer-only listing against the ASIN the seller supplied, looking up the product type", async () => {
    const { c, calls } = connector({
      "GET /catalog/2022-04-01/items?identifiers=B08N5WRWNW&identifiersType=ASIN": () =>
        json(fixture("catalog_search.json")),
      [`PUT ${ITEM}`]: () => json(fixture("submission_accepted.json")),
    });
    const res = await c.createListing(account, { ...draft, channelHints: { amazon: { asin: "B08N5WRWNW" } } });
    expect(res).toEqual({
      kind: "ok",
      value: {
        externalListingId: "MAS-TEE-001",
        externalIds: { sku: "MAS-TEE-001", asin: "B08N5WRWNW", productType: "SHIRT" },
        processing: true,
      },
    });
    const put = calls.find((r) => r.method === "PUT");
    expect(put?.url).toContain(`marketplaceIds=${MP}`);
    // Amazon refuses includedData=identifiers outside VALIDATION_PREVIEW mode.
    expect(put?.url).not.toContain("identifiers");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      productType: "SHIRT",
      requirements: "LISTING_OFFER_ONLY",
      attributes: {
        merchant_suggested_asin: [{ marketplace_id: MP, value: "B08N5WRWNW" }],
        condition_type: [{ marketplace_id: MP, value: "used_very_good" }],
        condition_note: [{ marketplace_id: MP, value: "Worn twice, no marks." }],
        purchasable_offer: [
          { marketplace_id: MP, currency: "GBP", our_price: [{ schedule: [{ value_with_tax: 12.5 }] }] },
        ],
        fulfillment_availability: [{ fulfillment_channel_code: "DEFAULT", quantity: 5 }],
      },
    });
  });

  it("finds the ASIN from an EAN barcode when no ASIN is given", async () => {
    const { c, calls } = connector({
      "GET /catalog/2022-04-01/items?identifiers=5012345678900&identifiersType=EAN": () =>
        json(fixture("catalog_search.json")),
      [`PUT ${ITEM}`]: () => json(fixture("submission_accepted.json")),
    });
    const res = await c.createListing(account, { ...draft, attributes: { barcode: "5012345678900" } });
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") expect(res.value.externalIds.asin).toBe("B08N5WRWNW");
    expect(calls[0]?.url).toContain(`marketplaceIds=${MP}`);
  });

  it("explains what is missing when there is neither an ASIN nor a usable barcode, without calling Amazon", async () => {
    const { c, calls } = connector({});
    const res = await c.createListing(account, draft);
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("amazon.needs_asin");
    expect(calls.length).toBe(0);
    const bad = await c.createListing(account, { ...draft, attributes: { barcode: "ABC-123" } });
    expect(bad.kind).toBe("terminal");
    if (bad.kind === "terminal") expect(bad.code).toBe("amazon.barcode.shape");
  });

  it("reports a barcode Amazon does not know", async () => {
    const { c } = connector({
      "GET /catalog/2022-04-01/items": () => json(JSON.stringify({ numberOfResults: 0, items: [] })),
    });
    const res = await c.createListing(account, { ...draft, attributes: { barcode: "5012345678900" } });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.code).toBe("amazon.barcode_not_found");
  });

  it("surfaces Amazon's rejection of the offer", async () => {
    const { c } = connector({
      "GET /catalog/2022-04-01/items": () => json(fixture("catalog_search.json")),
      [`PUT ${ITEM}`]: () => json(fixture("submission_invalid.json")),
    });
    const res = await c.createListing(account, { ...draft, channelHints: { amazon: { asin: "B08N5WRWNW" } } });
    expect(res.kind).toBe("terminal");
    if (res.kind === "terminal") expect(res.messageForSeller).toContain("condition_type");
  });
});

describe("Amazon listing edits and reads", () => {
  it("updateListing patches price, condition, title, description and images in one call", async () => {
    const { c, calls } = connector({ [`PATCH ${ITEM}`]: () => json(fixture("submission_accepted.json")) });
    const res = await c.updateListing(account, tee, {
      title: "Mastore Tee v2",
      description: "Fresh description",
      priceMinor: 1399,
      condition: "used_good",
      photoUrls: ["https://example.com/a.jpg", "https://example.com/b.jpg"],
    });
    expect(res.kind).toBe("ok");
    const body = JSON.parse(calls[0]?.body ?? "{}");
    const paths = body.patches.map((p: { path: string }) => p.path);
    expect(paths).toEqual([
      "/attributes/purchasable_offer",
      "/attributes/condition_type",
      "/attributes/condition_note",
      "/attributes/item_name",
      "/attributes/product_description",
      "/attributes/main_product_image_locator",
      "/attributes/other_product_image_locator_1",
    ]);
    expect(body.patches[3].value).toEqual([{ marketplace_id: MP, value: "Mastore Tee v2" }]);
    expect(body.patches[5].value).toEqual([{ marketplace_id: MP, media_location: "https://example.com/a.jpg" }]);
  });

  it("updateListing with nothing to change makes no call", async () => {
    const { c, calls } = connector({});
    expect((await c.updateListing(account, tee, {})).kind).toBe("ok");
    expect(calls.length).toBe(0);
  });

  it("snapshotListing reads quantity, price and title from getListingsItem, and a 404 as ended", async () => {
    const { c, calls } = connector({ [`GET ${ITEM}`]: () => json(fixture("listing_item.json")) });
    const res = await c.snapshotListing(account, tee);
    expect(res).toEqual({
      kind: "ok",
      value: {
        available: 4,
        priceMinor: 1250,
        title: "Mastore Test Tee, Medium, Navy",
        status: "active",
        review: { state: "live" },
      },
    });
    expect(calls[0]?.url).toContain("includedData=summaries,attributes,offers,fulfillmentAvailability,issues");
    const gone = connector({ [`GET ${ITEM}`]: () => json("{}", 404) });
    const g = await gone.c.snapshotListing(account, tee);
    expect(g.kind).toBe("ok");
    if (g.kind === "ok") expect(g.value.status).toBe("ended");
  });

  it("a hidden offer reports the price the seller set, and brand approval first with Amazon's approval link", async () => {
    // Shape seen on amazon.co.uk, 20 Oct 2026: price lowered after a high-price block, brand still gated.
    const item = {
      sku: "MAS-TEE-001",
      summaries: [
        { marketplaceId: MP, asin: "0141036141", productType: "ABIS_BOOK", status: ["DISCOVERABLE"], itemName: "1984" },
      ],
      attributes: {
        purchasable_offer: [
          {
            currency: "GBP",
            audience: "ALL",
            our_price: [{ schedule: [{ value_with_tax: 12.99 }] }],
            marketplace_id: MP,
          },
        ],
      },
      offers: [
        { marketplaceId: MP, offerType: "B2C", price: { currency: "GBP", currencyCode: "GBP", amount: "49.99" } },
      ],
      fulfillmentAvailability: [{ fulfillmentChannelCode: "DEFAULT", quantity: 5 }],
      issues: [
        {
          code: "18555",
          message: "Your selling price appears to be higher than expected.",
          severity: "ERROR",
          categories: ["INVALID_PRICE"],
        },
        {
          code: "18299",
          message: "You need approval to list this brand.",
          severity: "ERROR",
          categories: ["QUALIFICATION_REQUIRED", "LISTING"],
        },
      ],
    };
    const { c } = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(item)) });
    const res = await c.snapshotListing(account, tee);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.priceMinor).toBe(1299);
    expect(res.value.review?.state).toBe("problem");
    expect(res.value.review?.message).toMatch(/^Amazon needs to approve your account for this brand/);
    expect(res.value.review?.message).toContain("price is too high");
    expect(res.value.review?.action).toEqual({
      label: "Request approval on Amazon",
      url: "https://sellercentral.amazon.co.uk/hz/approvalrequest/restrictions/approve?asin=0141036141",
    });
  });

  it("while Amazon builds a new offer its quantity is unknown: never read as 0, so stock is left alone", async () => {
    // Shape seen on amazon.co.uk, 20 Oct 2026: for about 75 minutes after publishing, Amazon reported no
    // live quantity; Mastore read that as 0 and set the seller's stock to 0.
    const building = {
      sku: "MAS-TEE-001",
      summaries: [
        {
          marketplaceId: MP,
          asin: "1036979954",
          productType: "ABIS_BOOK",
          status: ["DISCOVERABLE"],
          itemName: "Allah & Me",
        },
      ],
      attributes: {
        fulfillment_availability: [{ fulfillment_channel_code: "DEFAULT", quantity: 20 }],
        purchasable_offer: [
          {
            currency: "GBP",
            audience: "ALL",
            our_price: [{ schedule: [{ value_with_tax: 7.99 }] }],
            marketplace_id: MP,
          },
        ],
      },
      offers: [],
      fulfillmentAvailability: [],
      issues: [],
    };
    const { c } = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(building)) });
    const q = await c.pullListingQuantities(account, [tee]);
    expect(q.kind).toBe("ok");
    if (q.kind === "ok") expect(q.value.has("MAS-TEE-001")).toBe(false);
    const snap = await c.snapshotListing(account, tee);
    expect(snap.kind === "ok" && snap.value.available).toBe(20);
  });

  it("while Amazon is still applying a quantity, the old number is not read as the seller's edit", async () => {
    // Shape seen on amazon.co.uk, 20 Oct 2026: told 18, still showing 20 several minutes later.
    const applying = {
      sku: "MAS-TEE-001",
      summaries: [
        {
          marketplaceId: MP,
          asin: "1036979954",
          productType: "ABIS_BOOK",
          status: ["BUYABLE", "DISCOVERABLE"],
          itemName: "Allah & Me",
        },
      ],
      attributes: { fulfillment_availability: [{ fulfillment_channel_code: "DEFAULT", quantity: 18 }] },
      offers: [],
      fulfillmentAvailability: [{ fulfillmentChannelCode: "DEFAULT", quantity: 20 }],
      issues: [],
    };
    const { c } = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(applying)) });
    const q = await c.pullListingQuantities(account, [tee]);
    expect(q.kind === "ok" && q.value.has("MAS-TEE-001")).toBe(false);
    const settled = { ...applying, fulfillmentAvailability: [{ fulfillmentChannelCode: "DEFAULT", quantity: 18 }] };
    const s = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(settled)) });
    const q2 = await s.c.pullListingQuantities(account, [tee]);
    expect(q2.kind === "ok" && q2.value.get("MAS-TEE-001")).toBe(18);
  });

  it("an offer attached to the catalogue page but not yet buyable is still waiting, not live", async () => {
    // Shape seen on amazon.co.uk, 20 Oct 2026: Seller Central "Missing offer" while Amazon builds it.
    const item = {
      sku: "MAS-TEE-001",
      summaries: [
        {
          marketplaceId: MP,
          asin: "1036979954",
          productType: "ABIS_BOOK",
          status: ["DISCOVERABLE"],
          itemName: "Allah & Me",
        },
      ],
      attributes: {
        purchasable_offer: [
          {
            currency: "GBP",
            audience: "ALL",
            our_price: [{ schedule: [{ value_with_tax: 7.99 }] }],
            marketplace_id: MP,
          },
        ],
      },
      offers: [],
      fulfillmentAvailability: [],
      issues: [],
    };
    const { c } = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(item)) });
    const res = await c.snapshotListing(account, tee);
    expect(res.kind === "ok" && res.value.review).toEqual({ state: "processing" });
    const buyable = { ...item, summaries: [{ ...item.summaries[0], status: ["BUYABLE", "DISCOVERABLE"] }] };
    const live = connector({ [`GET ${ITEM}`]: () => json(JSON.stringify(buyable)) });
    const r2 = await live.c.snapshotListing(account, tee);
    expect(r2.kind === "ok" && r2.value.review).toEqual({ state: "live" });
  });

  it("listingRestriction turns APPROVAL_REQUIRED into a plain message with Amazon's link, and nothing into null", async () => {
    const gated = connector({
      "GET /listings/2021-08-01/restrictions": () =>
        json(
          JSON.stringify({
            restrictions: [
              {
                marketplaceId: MP,
                conditionType: "used_very_good",
                reasons: [
                  {
                    reasonCode: "APPROVAL_REQUIRED",
                    message: "You need approval to list this brand.",
                    links: [
                      {
                        resource:
                          "https://sellercentral.amazon.co.uk/hz/approvalrequest/restrictions/approve?asin=0141036141",
                        verb: "GET",
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        ),
    });
    const r = await gated.c.listingRestriction(account, { categoryId: "0141036141", condition: "used_very_good" });
    expect(r).toEqual({
      kind: "ok",
      value: {
        message: expect.stringMatching(
          /^Amazon needs to approve your account for this brand before you can sell this item/,
        ),
        action: {
          label: "Request approval on Amazon",
          url: "https://sellercentral.amazon.co.uk/hz/approvalrequest/restrictions/approve?asin=0141036141",
        },
      },
    });
    const q = new URL(gated.calls[0]?.url ?? "").searchParams;
    expect([q.get("asin"), q.get("sellerId"), q.get("conditionType")]).toEqual([
      "0141036141",
      SELLER,
      "used_very_good",
    ]);
    const open = connector({ "GET /listings/2021-08-01/restrictions": () => json('{"restrictions":[]}') });
    expect(await open.c.listingRestriction(account, { categoryId: "B000TEST01" })).toEqual({ kind: "ok", value: null });
  });

  it("pullListingQuantities reads each listing and treats a missing one as zero", async () => {
    const { c } = connector({
      [`GET ${ITEM}`]: () => json(fixture("listing_item.json")),
      [`GET /listings/2021-08-01/items/${SELLER}/GONE`]: () => json("{}", 404),
    });
    const res = await c.pullListingQuantities(account, [
      tee,
      { channelListingId: "cl-2", externalListingId: "GONE", externalIds: { sku: "GONE" } },
    ]);
    expect(res.kind).toBe("ok");
    if (res.kind === "ok")
      expect([...res.value.entries()]).toEqual([
        ["MAS-TEE-001", 4],
        ["GONE", 0],
      ]);
  });

  it("listRemoteListings pages searchListingsItems and maps SKU, ASIN, product type, price and quantity", async () => {
    const { c, calls } = connector({
      [`GET /listings/2021-08-01/items/${SELLER}?`]: () => json(fixture("listing_search.json")),
    });
    const res = await c.listRemoteListings(account);
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.nextCursor).toBe("eyJwYWdlIjoyfQ==");
    expect(res.value.items).toEqual([
      {
        externalListingId: "MAS-TEE-001",
        externalIds: { sku: "MAS-TEE-001", asin: "B08N5WRWNW", productType: "SHIRT" },
        title: "Mastore Test Tee, Medium, Navy",
        sku: "MAS-TEE-001",
        quantity: 4,
        price: { amountMinor: 1250, currency: "GBP" },
        status: "active",
        photoUrls: [],
      },
      {
        externalListingId: "MAS-A2102D",
        externalIds: { sku: "MAS-A2102D", asin: "B07XJ8C8F5", productType: "SHOES" },
        title: "Trainers, UK 9",
        sku: "MAS-A2102D",
        quantity: 0,
        price: { amountMinor: 0, currency: "GBP" },
        status: "active",
        photoUrls: [],
      },
    ]);
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("marketplaceIds")).toBe(MP);
    expect(u.searchParams.get("includedData")).toBe("summaries,offers,fulfillmentAvailability");
    await c.listRemoteListings(account, "eyJwYWdlIjoyfQ==");
    expect(new URL(calls[1]?.url ?? "").searchParams.get("pageToken")).toBe("eyJwYWdlIjoyfQ==");
  });
});

describe("Amazon orders", () => {
  it("pullOrders maps unshipped orders to sales in pence per unit, cancelled orders to cancellations, skips lines without a SKU and PendingAvailability orders", async () => {
    const { c, calls } = connector({
      "GET /orders/v0/orders?": () => json(fixture("orders.json")),
      "GET /orders/v0/orders/203-1234567-1234567/orderItems": () => json(fixture("order_items_sale.json")),
      "GET /orders/v0/orders/203-7654321-7654321/orderItems": () => json(fixture("order_items_cancel.json")),
    });
    const res = await c.pullOrders(account, "2026-09-26T09:00:00.000Z");
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.items).toEqual([
      {
        type: "sale",
        externalOrderId: "203-1234567-1234567",
        externalLineId: "58888888888888",
        externalListingId: "MAS-TEE-001",
        quantity: 2,
        unitPrice: { amountMinor: 1250, currency: "GBP" },
        occurredAt: "2026-09-26T11:20:05Z",
      },
      {
        type: "cancellation",
        externalOrderId: "203-7654321-7654321",
        externalLineId: "58888888888890",
        quantity: 1,
        occurredAt: "2026-09-26T08:00:00Z",
      },
    ]);
    expect(res.value.nextCursor).toBe("MRgZW55IGRvbGxhcnMgd2l0aCB0d28gY2VudHM=");
    const first = new URL(calls[0]?.url ?? "");
    expect(first.searchParams.get("MarketplaceIds")).toBe(MP);
    expect(first.searchParams.get("LastUpdatedAfter")).toBe("2026-09-26T09:00:00.000Z");
    expect(calls.filter((r) => r.url.includes("/orderItems")).length).toBe(2);
  });

  it("pullOrders passes NextToken instead of the date on later pages", async () => {
    const { c, calls } = connector({
      "GET /orders/v0/orders?": () => json(JSON.stringify({ payload: { Orders: [] } })),
    });
    await c.pullOrders(account, "2026-09-26T09:00:00.000Z", "tok3n");
    const u = new URL(calls[0]?.url ?? "");
    expect(u.searchParams.get("NextToken")).toBe("tok3n");
    expect(u.searchParams.has("LastUpdatedAfter")).toBe(false);
  });

  it("pullOrder fetches one order and its items", async () => {
    const { c } = connector({
      "GET /orders/v0/orders/203-1234567-1234567/orderItems": () => json(fixture("order_items_sale.json")),
      "GET /orders/v0/orders/203-1234567-1234567": () => json(fixture("order.json")),
    });
    const res = await c.pullOrder(account, "203-1234567-1234567");
    expect(res.kind).toBe("ok");
    if (res.kind === "ok") {
      expect(res.value.length).toBe(1);
      expect(res.value[0]?.type).toBe("sale");
    }
  });

  it("a buyer's cancellation request is flagged alongside the sale, which still holds the stock", async () => {
    const items = JSON.parse(fixture("order_items_sale.json"));
    items.payload.OrderItems[0].BuyerRequestedCancel = {
      IsBuyerRequestedCancel: "true",
      BuyerCancelReason: "Ordered by mistake",
    };
    const { c } = connector({
      "GET /orders/v0/orders/203-1234567-1234567/orderItems": () => json(JSON.stringify(items)),
      "GET /orders/v0/orders/203-1234567-1234567": () => json(fixture("order.json")),
    });
    const res = await c.pullOrder(account, "203-1234567-1234567");
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") return;
    expect(res.value.map((i) => i.type)).toEqual(["cancel_requested", "sale"]);
    expect(res.value[0]).toMatchObject({
      externalOrderId: "203-1234567-1234567",
      externalLineId: "58888888888888",
      reason: "Ordered by mistake",
    });
  });
});

describe("Amazon book lookup", () => {
  it("reads title, author (as on the cover) and published language for an ISBN", async () => {
    // Shape Amazon returned for ISBN 9781036979959 on 21 Oct 2026.
    const item = {
      items: [
        {
          asin: "1036979954",
          summaries: [
            {
              marketplaceId: MP,
              itemName: "Allah & Me - Autumn Edition",
              contributors: [{ role: { displayName: "Author", value: "author" }, value: "Farooq, Sumiyyah" }],
            },
          ],
          attributes: {
            language: [
              { type: "published", value: "english", marketplace_id: MP },
              { type: "original", value: "english", marketplace_id: MP },
            ],
          },
        },
      ],
    };
    const { c, calls } = connector({ "GET /catalog/2022-04-01/items": () => json(JSON.stringify(item)) });
    expect(await c.lookupBook(account, "978-1-0369-7995-9")).toEqual({
      kind: "ok",
      value: { title: "Allah & Me - Autumn Edition", author: "Sumiyyah Farooq", language: "English" },
    });
    const q = new URL(calls[0]?.url ?? "").searchParams;
    expect([q.get("identifiers"), q.get("identifiersType")]).toEqual(["9781036979959", "ISBN"]);
    const none = connector({ "GET /catalog/2022-04-01/items": () => json('{"items":[]}') });
    expect(await none.c.lookupBook(account, "9780000000000")).toEqual({ kind: "ok", value: null });
  });
});

describe("Amazon notification subscription", () => {
  it("subscribes the seller to ORDER_CHANGE with the order filter Amazon requires; already subscribed is fine", async () => {
    const { c, calls } = connector(
      { "POST /notifications/v1/subscriptions/ORDER_CHANGE": () => json('{"payload":{"subscriptionId":"s1"}}') },
      { notificationDestinationId: "dest-1" },
    );
    expect(await c.subscribeSellerEvents(account)).toEqual({ kind: "ok", value: undefined });
    const body = JSON.parse(calls[0]?.body ?? "{}");
    // Shape Amazon accepted on 20 Oct 2026; with marketplaceIds in the filter it returns 400.
    expect(body).toEqual({
      payloadVersion: "1.0",
      destinationId: "dest-1",
      processingDirective: {
        eventFilter: {
          eventFilterType: "ORDER_CHANGE",
          orderChangeTypes: ["OrderStatusChange", "BuyerRequestedChange"],
        },
      },
    });
    const again = connector(
      { "POST /notifications/v1/subscriptions/ORDER_CHANGE": () => json('{"errors":[{"code":"Conflict"}]}', 409) },
      { notificationDestinationId: "dest-1" },
    );
    expect((await again.c.subscribeSellerEvents(account)).kind).toBe("ok");
  });

  it("without a registered destination it subscribes nothing", async () => {
    const { c, calls } = connector({});
    expect((await c.subscribeSellerEvents(account)).kind).toBe("ok");
    expect(calls).toHaveLength(0);
  });
});

describe("Amazon notifications (forwarded from SQS)", () => {
  it("verifies the forwarder's HMAC, routes by seller id and exposes the order id", async () => {
    const { c } = connector({});
    const body = fixture("order_change.json");
    const res = await c.verifyWebhook({
      headers: { "x-mastore-signature": signBody(SECRET, body) },
      rawBody: body,
      url: "",
    });
    expect(res).toEqual({
      valid: true,
      externalEventId: "8e009934-da2c-4f9c-9bc2-d4f30b4e2fbf",
      topic: "ORDER_CHANGE",
      externalAccountId: SELLER,
      externalOrderId: "203-1234567-1234567",
    });
  });

  it("rejects a bad signature, a missing signature, and everything when no secret is configured", async () => {
    const { c } = connector({});
    const body = fixture("order_change.json");
    expect((await c.verifyWebhook({ headers: { "x-mastore-signature": "00" }, rawBody: body, url: "" })).valid).toBe(
      false,
    );
    expect((await c.verifyWebhook({ headers: {}, rawBody: body, url: "" })).valid).toBe(false);
    const none = connector({}, { forwardSecret: undefined });
    expect(
      (
        await none.c.verifyWebhook({
          headers: { "x-mastore-signature": signBody(SECRET, body) },
          rawBody: body,
          url: "",
        })
      ).valid,
    ).toBe(false);
  });

  it("accepts the SQS message envelope around the notification", async () => {
    const { c } = connector({});
    const wrapped = JSON.stringify({ MessageId: "m1", Body: fixture("order_change.json") });
    const res = await c.verifyWebhook({
      headers: { "x-mastore-signature": signBody(SECRET, wrapped) },
      rawBody: wrapped,
      url: "",
    });
    expect(res.valid).toBe(true);
    expect(res.externalOrderId).toBe("203-1234567-1234567");
  });

  it("parseInbound leaves a new sale to the order fetch, and emits cancellations straight away", async () => {
    const { c } = connector({});
    expect(await c.parseInbound(JSON.parse(fixture("order_change.json")), "ORDER_CHANGE")).toEqual([]);
    expect(await c.parseInbound(JSON.parse(fixture("order_change_cancelled.json")), "ORDER_CHANGE")).toEqual([
      {
        type: "cancellation",
        externalOrderId: "203-7654321-7654321",
        externalLineId: "58888888888890",
        quantity: 1,
        occurredAt: "2026-09-26T12:59:58.000Z",
      },
    ]);
    expect(await c.parseInbound({}, "SOMETHING_ELSE")).toEqual([]);
  });

  it("parseInbound flags a buyer's cancellation request on an order Amazon has not cancelled yet", async () => {
    const { c } = connector({});
    const n = JSON.parse(fixture("order_change.json"));
    n.Payload.OrderChangeNotification.OrderChangeType = "BuyerRequestedChange";
    n.Payload.OrderChangeNotification.Summary.OrderItems[0].IsBuyerRequestedCancel = true;
    expect(await c.parseInbound(n, "ORDER_CHANGE")).toEqual([
      {
        type: "cancel_requested",
        externalOrderId: "203-1234567-1234567",
        externalLineId: "58888888888888",
        occurredAt: "2026-09-26T11:20:09.284Z",
      },
    ]);
  });
});

describe("Amazon misc", () => {
  it("healthCheck runs the UK listings check", async () => {
    const { c, calls } = connector({
      [`GET /listings/2021-08-01/items/${SELLER}`]: () => json(JSON.stringify({ items: [] })),
    });
    const h = await c.healthCheck(account);
    expect(h.ok).toBe(true);
    expect(calls[0]?.url).toContain(`/listings/2021-08-01/items/${SELLER}`);
  });

  it("uses the production host when configured", async () => {
    const { c, calls } = connector(
      { [`GET /listings/2021-08-01/items/${SELLER}`]: () => json("{}", 500) },
      { env: "production" },
    );
    await c.healthCheck(account);
    expect(calls[0]?.url.startsWith("https://sellingpartnerapi-eu.amazon.com/")).toBe(true);
  });
});

const RETURNS_TSV = [
  "Order ID\tOrder date\tReturn request date\tReturn request status\tAmazon RMA ID\tASIN\tMerchant SKU\tReturn quantity\tReturn Reason\tOrder Item ID",
  "203-1234567-1234567\t2026-10-01\t2026-10-05T10:00:00Z\tApproved\tRMA1\tB000TEST01\tBOOK-A\t1\tNOT_AS_DESCRIBED\t11122233344455",
  "203-7654321-7654321\t2026-10-02\t2026-10-06T10:00:00Z\tRejected\tRMA2\tB000TEST02\tBOOK-B\t1\tNO_LONGER_NEEDED\t99988877766655",
].join("\n");

describe("Amazon returns report", () => {
  it("parses returns by column name, one return per row, skipping rejected requests", () => {
    expect(parseReturnsReport(RETURNS_TSV)).toEqual([
      {
        type: "return",
        externalOrderId: "203-1234567-1234567",
        externalLineId: "11122233344455",
        quantity: 1,
        occurredAt: "2026-10-05T10:00:00.000Z",
        reason: "not as described",
      },
    ]);
    expect(parseReturnsReport("")).toEqual([]);
    expect(parseReturnsReport("something\telse\n1\t2")).toEqual([]);
  });

  it("requests the seller-fulfilled returns report for amazon.co.uk", async () => {
    const { c, calls } = connector({
      "POST /reports/2021-06-30/reports": () => json(JSON.stringify({ reportId: "R1" }), 202),
    });
    const r = await c.requestReturnsReport(account, "2026-09-01T00:00:00.000Z");
    expect(r).toEqual({ kind: "ok", value: { reportId: "R1" } });
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      reportType: "GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE",
      marketplaceIds: [MP],
      dataStartTime: "2026-09-01T00:00:00.000Z",
    });
  });

  it("reports pending while Amazon builds it, and no returns when Amazon cancels an empty report", async () => {
    const pending = connector({
      "GET /reports/2021-06-30/reports/R1": () => json(JSON.stringify({ processingStatus: "IN_PROGRESS" })),
    });
    expect(await pending.c.collectReturnsReport(account, "R1")).toEqual({ kind: "ok", value: { state: "pending" } });
    const empty = connector({
      "GET /reports/2021-06-30/reports/R1": () => json(JSON.stringify({ processingStatus: "CANCELLED" })),
    });
    expect(await empty.c.collectReturnsReport(account, "R1")).toEqual({
      kind: "ok",
      value: { state: "done", items: [] },
    });
  });

  it("downloads and unzips a finished report without sending the Amazon token to the download link", async () => {
    const { c, calls } = connector({
      "GET /reports/2021-06-30/reports/R1": () =>
        json(JSON.stringify({ processingStatus: "DONE", reportDocumentId: "D1" })),
      "GET /reports/2021-06-30/documents/D1": () =>
        json(JSON.stringify({ url: "https://tortuga.example.com/doc-D1", compressionAlgorithm: "GZIP" })),
      "GET /doc-D1": () => new Response(gzipSync(Buffer.from(RETURNS_TSV)), { status: 200 }),
    });
    const r = await c.collectReturnsReport(account, "R1");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok" && r.value.state === "done") expect(r.value.items).toHaveLength(1);
    else throw new Error("expected a finished report");
    expect(calls[2]?.headers["x-amz-access-token"]).toBeUndefined();
  });
});

describe("Amazon's processing of a new offer", () => {
  it("reads no summary as still processing, and an ERROR issue as a problem in Amazon's words", async () => {
    const waiting = connector({
      [`GET ${ITEM}`]: () =>
        json(
          JSON.stringify({ sku: "MAS-TEE-001", summaries: [], offers: [], fulfillmentAvailability: [], issues: [] }),
        ),
    });
    const w = await waiting.c.snapshotListing(account, tee);
    expect(w.kind === "ok" && w.value.review).toEqual({ state: "processing" });
    const bad = connector({
      [`GET ${ITEM}`]: () =>
        json(
          JSON.stringify({
            sku: "MAS-TEE-001",
            summaries: [],
            offers: [],
            fulfillmentAvailability: [],
            issues: [{ code: "90220", message: "condition_type is required", severity: "ERROR" }],
          }),
        ),
    });
    const b = await bad.c.snapshotListing(account, tee);
    expect(b.kind === "ok" && b.value.review).toEqual({ state: "problem", message: "condition_type is required" });
  });
});
