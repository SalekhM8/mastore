import type { Page, PushResult, RemoteListing } from "@/domain/channels/types";
import type { DepopConfig } from "./config";
import { apiUrl, classify, exchange, headers, jsonHeaders, toDecimal, toMinor } from "./http";
import { Product, ProductsPage, UpsertResponse } from "./schemas";

/**
 * Depop listings, keyed by SKU. PUT is an upsert of the whole listing and the only way to bring a
 * sold or removed listing back; PATCH changes price and quantity on a listing that is on sale and
 * cannot take quantity to zero or from zero. Mark-as-sold is how stock reaches zero.
 */

export type Condition = "brand_new" | "used_like_new" | "used_excellent" | "used_good" | "used_fair";

export const CONDITION_MAP: Record<string, Condition> = {
  new: "brand_new",
  new_other: "brand_new",
  refurbished: "used_like_new",
  used_like_new: "used_like_new",
  used_very_good: "used_excellent",
  used_good: "used_good",
  used_acceptable: "used_fair",
  for_parts: "used_fair",
};

export interface ListingDraft {
  readonly sku: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly photoUrls: readonly string[];
  readonly department: string;
  readonly productType: string;
  readonly condition: Condition;
  readonly brandName: string;
  readonly countryCode: string;
  readonly nationalShippingMinor: number;
  readonly sizeSetId?: number;
  readonly sizeId?: number;
  readonly colours?: readonly string[];
  readonly attributes?: Readonly<Record<string, readonly string[]>>;
}

export interface Snapshot {
  readonly sku: string;
  readonly productId: string;
  readonly slug: string;
  readonly status: string;
  readonly title: string;
  readonly available: number;
  readonly priceMinor: number;
  readonly photoUrls: readonly string[];
  readonly raw: (typeof Product)["_output"];
}

function firstLine(description: string): string {
  return description.split(/\r?\n/)[0]?.trim().slice(0, 80) || description.slice(0, 80);
}

function toSnapshot(p: (typeof Product)["_output"]): Snapshot {
  return {
    sku: p.sku ?? String(p.product_id),
    productId: String(p.product_id),
    slug: p.slug,
    status: p.status,
    title: firstLine(p.description),
    available: p.status === "STATUS_ONSALE" ? p.quantity : 0,
    priceMinor: toMinor(p.price_amount),
    photoUrls: p.pictures.map((pic) => pic.url),
    raw: p,
  };
}

export function snapshotToRemote(s: Snapshot): RemoteListing {
  const gone = s.status.startsWith("STATUS_DELETED") || s.status.includes("BANNED");
  return {
    externalListingId: s.sku,
    externalIds: { sku: s.sku, productId: s.productId, slug: s.slug },
    title: s.title,
    sku: s.sku,
    quantity: s.available,
    price: { amountMinor: s.priceMinor, currency: "GBP" },
    status: gone ? "ended" : "active",
    photoUrls: s.photoUrls,
  };
}

function skuPath(sku: string, suffix = ""): string {
  return `/api/v1/products/by-sku/${encodeURIComponent(sku)}/${suffix}`;
}

export async function getProduct(cfg: DepopConfig, token: string, sku: string): Promise<PushResult<Snapshot>> {
  const res = await exchange(cfg, apiUrl(cfg, skuPath(sku)), { method: "GET", headers: headers(token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing lookup");
  const parsed = Product.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "depop.product.shape", messageForSeller: "Depop returned an unexpected listing." };
  }
  return { kind: "ok", value: toSnapshot(parsed.data) };
}

const PAGE = 100;

/** One page of every listing the shop has, newest first. Cursor is Depop's opaque cursor. */
export async function listProducts(
  cfg: DepopConfig,
  token: string,
  cursor?: string,
): Promise<PushResult<Page<RemoteListing>>> {
  const q = new URLSearchParams({
    limit: String(PAGE),
    state: "all",
    sort_by: "id_desc",
    ...(cursor ? { cursor } : {}),
  });
  const res = await exchange(cfg, apiUrl(cfg, `/api/v1/products/?${q}`), { method: "GET", headers: headers(token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing search");
  const parsed = ProductsPage.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "depop.products.shape",
      messageForSeller: "Depop returned an unexpected listing page.",
    };
  }
  const items = parsed.data.data.map((p) => snapshotToRemote(toSnapshot(p)));
  const next = parsed.data.meta?.has_more && parsed.data.meta.cursor ? parsed.data.meta.cursor : undefined;
  return { kind: "ok", value: { items, ...(next ? { nextCursor: next } : {}) } };
}

function putBody(d: ListingDraft): Record<string, unknown> {
  return {
    address: { country_code: d.countryCode },
    description: d.description.slice(0, 1000),
    price_currency: "GBP",
    price_amount: toDecimal(d.priceMinor),
    national_shipping_cost: toDecimal(d.nationalShippingMinor),
    quantity: Math.max(1, d.quantity),
    pictures: d.photoUrls.slice(0, 8).map((url) => ({ url })),
    department: d.department,
    product_type: d.productType,
    ...(d.sizeSetId ? { size_set_id: d.sizeSetId } : {}),
    ...(d.sizeId ? { size_id: d.sizeId } : {}),
    condition: d.condition,
    ...(d.colours && d.colours.length > 0 ? { colour: d.colours.slice(0, 2) } : {}),
    brand_name: d.brandName || "unbranded",
    attributes: d.attributes ?? {},
  };
}

/** Create or fully replace the listing under this SKU. The product is on sale immediately. */
export async function upsert(
  cfg: DepopConfig,
  token: string,
  draft: ListingDraft,
): Promise<PushResult<{ productId: string; slug: string }>> {
  const res = await exchange(cfg, apiUrl(cfg, skuPath(draft.sku)), {
    method: "PUT",
    headers: jsonHeaders(token),
    body: JSON.stringify(putBody(draft)),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing");
  const parsed = UpsertResponse.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "depop.upsert.shape",
      messageForSeller: "Depop returned an unexpected listing response.",
    };
  }
  return { kind: "ok", value: { productId: String(parsed.data.product_id), slug: parsed.data.slug } };
}

/** Re-PUT an existing listing from its own GET body with a new quantity. Depop's restock path. */
export async function restock(cfg: DepopConfig, token: string, sku: string, quantity: number): Promise<PushResult> {
  const current = await getProduct(cfg, token, sku);
  if (current.kind !== "ok") return current;
  const p = current.value.raw;
  const body: Record<string, unknown> = {
    address: p.address,
    description: p.description,
    price_currency: p.price_currency,
    price_amount: p.price_amount,
    ...(p.national_shipping_cost !== undefined ? { national_shipping_cost: p.national_shipping_cost } : {}),
    ...(p.international_shipping_cost !== undefined
      ? { international_shipping_cost: p.international_shipping_cost }
      : {}),
    ...(p.depop_shipping !== undefined && p.national_shipping_cost === undefined
      ? { depop_shipping: p.depop_shipping }
      : {}),
    quantity: Math.max(1, quantity),
    pictures: p.pictures.map((pic) => ({ url: pic.url })),
    department: p.department,
    product_type: p.product_type,
    ...(p.size_set_id ? { size_set_id: p.size_set_id } : {}),
    ...(p.size_id ? { size_id: p.size_id } : {}),
    ...(p.condition ? { condition: p.condition } : {}),
    colour: p.colour,
    style: p.style,
    age: p.age,
    source: p.source,
    brand_name: p.brand || "unbranded",
    attributes: p.attributes,
  };
  const res = await exchange(cfg, apiUrl(cfg, skuPath(sku)), {
    method: "PUT",
    headers: jsonHeaders(token),
    body: JSON.stringify(body),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "restock");
  return { kind: "ok", value: undefined };
}

/** PATCH on a listing that is on sale: price, quantity (never zero). */
export async function patch(
  cfg: DepopConfig,
  token: string,
  sku: string,
  changes: { quantity?: number; priceMinor?: number },
): Promise<PushResult> {
  const body = {
    ...(changes.quantity !== undefined ? { quantity: changes.quantity } : {}),
    ...(changes.priceMinor !== undefined ? { price_amount: toDecimal(changes.priceMinor) } : {}),
  };
  if (Object.keys(body).length === 0) return { kind: "ok", value: undefined };
  const res = await exchange(cfg, apiUrl(cfg, skuPath(sku)), {
    method: "PATCH",
    headers: jsonHeaders(token),
    body: JSON.stringify(body),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "listing update");
  return { kind: "ok", value: undefined };
}

/** Takes a listing off sale, shown with a "sold" overlay. Succeeds even if it was not on sale. */
export async function markAsSold(cfg: DepopConfig, token: string, sku: string): Promise<PushResult> {
  const res = await exchange(cfg, apiUrl(cfg, skuPath(sku, "mark-as-sold/")), {
    method: "POST",
    headers: headers(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status === 404) return { kind: "ok", value: undefined };
  if (x.status < 200 || x.status >= 300) return classify(x, "listing removal");
  return { kind: "ok", value: undefined };
}
