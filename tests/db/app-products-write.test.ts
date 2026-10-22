import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as categoriesGET } from "@/app/api/app/v1/categories/route";
import { GET as lookupGET } from "@/app/api/app/v1/lookup/route";
import { GET as editGET } from "@/app/api/app/v1/products/[id]/edit/route";
import { POST as publishPOST } from "@/app/api/app/v1/products/[id]/publish/route";
import { GET as sellOnGET } from "@/app/api/app/v1/products/[id]/sell-on/route";
import { POST as updatePOST } from "@/app/api/app/v1/products/[id]/update/route";
import { POST as createPOST } from "@/app/api/app/v1/products/route";
import { GET as manyGET, POST as manyPOST } from "@/app/api/app/v1/publish-many/route";
import type { EditProductResponse, LookupResponse, SellOnResponse } from "@/contract/app-v1";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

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

async function owned() {
  const owner = await createUser();
  const ws = await createWorkspaceFor(owner);
  return { owner, ws };
}

const NEW = {
  title: "Hand-poured soy candle",
  description: "Fig and cedar, 200g.",
  priceMinor: 1450,
  condition: "new",
  brand: "Noor Home",
  colour: "Cream",
  size: "",
  material: "Soy wax",
  costMinor: 400,
  barcode: "5012345678900",
  photos: ["https://example.com/a.jpg", "https://example.com/b.jpg"],
  quantity: 3,
  sku: "",
};

describe("New and edit product", () => {
  it("creates a product with its stock through the ledger, its photos in order, and its details", async () => {
    const { owner, ws } = await owned();
    const res = await createPOST(post(owner, "products", NEW), params({}));
    expect(res.status).toBe(200);
    const { productId } = (await res.json()) as { productId: string };
    const edit = (await (
      await editGET(get(owner, `products/${productId}/edit`), params({ id: productId }))
    ).json()) as EditProductResponse;
    expect(edit.fields).toMatchObject({
      title: NEW.title,
      priceMinor: 1450,
      condition: "new",
      brand: "Noor Home",
      colour: "Cream",
      material: "Soy wax",
      costMinor: 400,
      barcode: "5012345678900",
      photos: NEW.photos,
    });
    expect(edit).toMatchObject({ itemType: "stocked", onHand: 3, listings: [] });
    const [ev] = await sql<{ kind: string; quantity_delta: number }[]>`
      select e.kind, e.quantity_delta from public.ledger_events e join public.skus s on s.id = e.sku_id
      where s.product_id = ${productId} and e.workspace_id = ${ws}`;
    expect(ev).toEqual({ kind: "restock", quantity_delta: 3 });
  });

  it("says which fields to check, in the web's words", async () => {
    const { owner } = await owned();
    const res = await createPOST(
      post(owner, "products", { ...NEW, title: "", priceMinor: 0, photos: ["ftp://x"] }),
      params({}),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("Check: Title, Price, Photos.");
  });

  it("edits once, sends to the ticked listings and lets an unticked one keep its own", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", ["ebay", "etsy"]);
    const edit = (await (
      await editGET(get(owner, `products/${f.productId}/edit`), params({ id: f.productId }))
    ).json()) as EditProductResponse;
    expect(edit.listings.map((l) => l.channelName).sort()).toEqual(["Etsy", "eBay"]);
    const res = await updatePOST(
      post(owner, `products/${f.productId}/update`, { fields: { title: "Blue teapot" }, sendTo: [f.listings.ebay] }),
      params({ id: f.productId }),
    );
    expect((await res.json()).notice).toBe("Saved. 1 listing updated, 1 kept as it was.");
    const [etsy] = await sql<
      { own_fields: string[] }[]
    >`select own_fields from public.channel_listings where id = ${f.listings.etsy}`;
    expect(etsy.own_fields).toEqual(["title"]);
    // Another workspace's product is not found, and nothing changes.
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", []);
    const r2 = await updatePOST(
      post(owner, `products/${theirs.productId}/update`, { fields: { title: "x" }, sendTo: null }),
      params({ id: theirs.productId }),
    );
    expect((await r2.json()).error.message).toBe("That product was not found.");
    expect(
      (await editGET(get(owner, `products/${theirs.productId}/edit`), params({ id: theirs.productId }))).status,
    ).toBe(404);
  });
});

describe("Scan", () => {
  it("opens the workspace's own product by barcode or SKU, and never another workspace's", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", []);
    await sql`update public.skus set barcode = '5012345678900' where id = ${f.skuId}`;
    const byCode = (await (
      await lookupGET(get(owner, "lookup?code=5012345678900"), params({}))
    ).json()) as LookupResponse;
    expect(byCode).toMatchObject({ kind: "product", productId: f.productId });
    const [sku] = await sql<{ sku: string }[]>`select sku from public.skus where id = ${f.skuId}`;
    const bySku = (await (
      await lookupGET(get(owner, `lookup?code=${sku.sku.toLowerCase()}`), params({}))
    ).json()) as LookupResponse;
    expect(bySku).toMatchObject({ kind: "product", productId: f.productId });

    const other = await owned();
    const notMine = (await (
      await lookupGET(get(other.owner, "lookup?code=5012345678900"), params({}))
    ).json()) as LookupResponse;
    expect(notMine).toEqual({ kind: "new", barcode: "5012345678900", book: null, couldNotLook: false });
    // An ISBN with no shop that can look books up: says so rather than pretending it searched.
    const isbn = (await (
      await lookupGET(get(other.owner, "lookup?code=9781847740397"), params({}))
    ).json()) as LookupResponse;
    expect(isbn).toEqual({ kind: "new", barcode: "9781847740397", book: null, couldNotLook: true });
    expect((await lookupGET(get(owner, "lookup?code=%3Cscript%3E"), params({}))).status).toBe(400);
  });
});

describe("Sell on and Publish many", () => {
  it("with nothing connected, there is nothing to plan and nothing is published", async () => {
    const { owner, ws } = await owned();
    const f = await createListedProduct(ws, "stocked", []);
    const plan = (await (
      await sellOnGET(get(owner, `products/${f.productId}/sell-on`), params({ id: f.productId }))
    ).json()) as SellOnResponse;
    expect(plan).toEqual({ plans: [], isOwner: true });
    const saved = await publishPOST(
      post(owner, `products/${f.productId}/publish`, { intent: "save", publish: [], answers: {} }),
      params({ id: f.productId }),
    );
    expect(await saved.json()).toEqual({ notice: "Saved. Nothing was published.", ok: true, sent: 0 });
    const pub = await publishPOST(
      post(owner, `products/${f.productId}/publish`, { intent: "publish", publish: [], answers: {} }),
      params({ id: f.productId }),
    );
    expect(await pub.json()).toEqual({ notice: "Nothing was published.", ok: true, sent: 0 });
    expect(
      (await publishPOST(post(owner, `products/${f.productId}/publish`, { intent: "go" }), params({ id: f.productId })))
        .status,
    ).toBe(400);
  });

  it("never plans, publishes or searches for another workspace", async () => {
    const { owner } = await owned();
    const other = await owned();
    const theirs = await createListedProduct(other.ws, "stocked", ["ebay"]);
    expect(
      (await sellOnGET(get(owner, `products/${theirs.productId}/sell-on`), params({ id: theirs.productId }))).status,
    ).toBe(404);
    const pub = await publishPOST(
      post(owner, `products/${theirs.productId}/publish`, {
        intent: "publish",
        publish: [theirs.accounts.ebay],
        answers: {},
      }),
      params({ id: theirs.productId }),
    );
    expect((await pub.json()).error.message).toBe("That product was not found.");
    const cats = await categoriesGET(get(owner, `categories?account=${theirs.accounts.ebay}&q=teapot`), params({}));
    expect(await cats.json()).toEqual({ results: [] });
    const many = await manyGET(get(owner, `publish-many?ids=${theirs.productId}`), params({}));
    expect(await many.json()).toEqual({ accounts: [], products: [] });
    const sent = await manyPOST(
      post(owner, "publish-many", { pairs: [{ productId: theirs.productId, accountId: theirs.accounts.ebay }] }),
      params({}),
    );
    expect((await sent.json()).notice).toBe("Publishing 0 listings. This page updates as they go live.");
    const jobs = await sql`select 1 from public.push_jobs where workspace_id = ${other.ws}`;
    expect(jobs).toHaveLength(0);
  });
});
