import type { Page, PushResult, RemoteListing } from "@/domain/channels/types";
import { type OnBuyConfig, SITE_ID } from "./config";
import { apiUrl, classify, exchange, headers, jsonHeaders, toMinor } from "./http";
import { BySkuResponse, CreateListingResponse, ListingsPage, ProductSearch } from "./schemas";

/**
 * OnBuy listings are offers against catalogue products (OPC), keyed by the seller's SKU and a
 * condition. Stock and price change through the by-SKU batch endpoint; a listing at stock 0 stays
 * on the account and comes back when stock does.
 */

/** OnBuy sells new and graded refurbished goods; used grades map to ungraded refurbished. */
export const CONDITION_MAP: Record<string, string> = {
  new: "new",
  new_other: "new",
  refurbished: "refurbished-ungraded",
  used_like_new: "refurbished-ungraded",
  used_very_good: "refurbished-ungraded",
  used_good: "refurbished-ungraded",
  used_acceptable: "refurbished-ungraded",
  for_parts: "refurbished-ungraded",
};

export interface Snapshot {
  readonly sku: string;
  readonly opc?: string;
  readonly title: string;
  readonly available: number;
  readonly priceMinor: number;
  readonly condition?: string;
  readonly photoUrls: readonly string[];
}

function toSnapshot(l: (typeof ListingsPage)["_output"]["results"][number]): Snapshot {
  const opc = l.opc ?? l.product_encoded_id;
  return {
    sku: l.sku,
    ...(opc ? { opc } : {}),
    title: l.name ?? l.sku,
    available: l.stock ?? 0,
    priceMinor: toMinor(l.price),
    ...(l.condition ? { condition: l.condition } : {}),
    photoUrls: l.image_url && !/default\.jpg$/.test(l.image_url) ? [l.image_url] : [],
  };
}

export function snapshotToRemote(s: Snapshot): RemoteListing {
  return {
    externalListingId: s.sku,
    externalIds: { sku: s.sku, ...(s.opc ? { opc: s.opc } : {}) },
    title: s.title,
    sku: s.sku,
    quantity: s.available,
    price: { amountMinor: s.priceMinor, currency: "GBP" },
    status: "active",
    photoUrls: s.photoUrls,
  };
}

export async function getListing(cfg: OnBuyConfig, token: string, sku: string): Promise<PushResult<Snapshot | null>> {
  const q = new URLSearchParams({ site_id: String(SITE_ID), "filter[sku]": sku });
  const res = await exchange(cfg, apiUrl(`/listings?${q}`), { method: "GET", headers: headers(cfg, token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing lookup");
  const parsed = ListingsPage.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "onbuy.listing.shape", messageForSeller: "OnBuy returned an unexpected listing." };
  }
  const hit = parsed.data.results.find((l) => l.sku === sku) ?? parsed.data.results[0];
  return { kind: "ok", value: hit ? toSnapshot(hit) : null };
}

const PAGE = 100;

export async function listListings(
  cfg: OnBuyConfig,
  token: string,
  offset: number,
): Promise<PushResult<Page<RemoteListing>>> {
  const q = new URLSearchParams({
    site_id: String(SITE_ID),
    limit: String(PAGE),
    offset: String(offset),
    "sort[last_created]": "desc",
  });
  const res = await exchange(cfg, apiUrl(`/listings?${q}`), { method: "GET", headers: headers(cfg, token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing search");
  const parsed = ListingsPage.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "onbuy.listings.shape",
      messageForSeller: "OnBuy returned an unexpected listing page.",
    };
  }
  const items = parsed.data.results.map((l) => snapshotToRemote(toSnapshot(l)));
  const total = parsed.data.metadata?.total_rows ?? 0;
  const next = offset + parsed.data.results.length;
  return {
    kind: "ok",
    value: { items, ...(parsed.data.results.length === PAGE && next < total ? { nextCursor: String(next) } : {}) },
  };
}

/** Batch endpoint used for one SKU. A per-SKU error inside a 200 is surfaced as terminal. */
export async function updateBySku(
  cfg: OnBuyConfig,
  token: string,
  sku: string,
  fields: { stock?: number; priceMinor?: number },
): Promise<PushResult> {
  const entry = {
    sku,
    ...(fields.stock !== undefined ? { stock: fields.stock } : {}),
    ...(fields.priceMinor !== undefined ? { price: Number((fields.priceMinor / 100).toFixed(2)) } : {}),
  };
  const res = await exchange(cfg, apiUrl("/listings/by-sku"), {
    method: "PUT",
    headers: jsonHeaders(cfg, token),
    body: JSON.stringify({ site_id: SITE_ID, listings: [entry] }),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing update");
  const parsed = BySkuResponse.safeParse(x.json);
  if (parsed.success && parsed.data.results) {
    const r = parsed.data.results;
    const err = Array.isArray(r) ? r.find((e) => e.sku === sku)?.error : r[sku]?.error;
    if (err) {
      return {
        kind: "terminal",
        code: /not found/i.test(err) ? "onbuy.not_found" : "onbuy.listing.rejected",
        messageForSeller: err,
      };
    }
  }
  return { kind: "ok", value: undefined };
}

/** The catalogue product an offer must attach to, found by barcode (EAN-13, UPC or ISBN). */
export async function findProductByBarcode(
  cfg: OnBuyConfig,
  token: string,
  barcode: string,
): Promise<PushResult<string | null>> {
  const q = new URLSearchParams({
    site_id: String(SITE_ID),
    "filter[field]": "product_code",
    "filter[query]": barcode,
    limit: "5",
  });
  const res = await exchange(cfg, apiUrl(`/products?${q}`), { method: "GET", headers: headers(cfg, token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "catalogue search");
  const parsed = ProductSearch.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "onbuy.search.shape",
      messageForSeller: "OnBuy returned an unexpected search result.",
    };
  }
  const exact = parsed.data.results.find((p) =>
    (p.product_codes ?? []).some((c) => c.replace(/^0+/, "") === barcode.replace(/^0+/, "")),
  );
  return { kind: "ok", value: (exact ?? parsed.data.results[0])?.opc ?? null };
}

export interface OfferDraft {
  readonly opc: string;
  readonly sku: string;
  readonly condition: string;
  readonly priceMinor: number;
  readonly stock: number;
  readonly handlingDays: number;
  readonly deliveryTemplateId?: number;
}

export async function createOffer(cfg: OnBuyConfig, token: string, draft: OfferDraft): Promise<PushResult> {
  const body = {
    site_id: SITE_ID,
    listings: {
      [draft.condition]: {
        sku: draft.sku,
        price: Number((draft.priceMinor / 100).toFixed(2)),
        stock: draft.stock,
        handling_time: draft.handlingDays,
        ...(draft.deliveryTemplateId ? { delivery_template_id: String(draft.deliveryTemplateId) } : {}),
      },
    },
  };
  const res = await exchange(cfg, apiUrl(`/products/${encodeURIComponent(draft.opc)}/listings`), {
    method: "POST",
    headers: jsonHeaders(cfg, token),
    body: JSON.stringify(body),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing");
  const parsed = CreateListingResponse.safeParse(x.json);
  if (parsed.success && parsed.data.success === false) {
    const err = parsed.data.error;
    const message =
      typeof err === "string"
        ? err
        : err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string"
          ? (err as { message: string }).message
          : "OnBuy did not accept the listing.";
    return { kind: "terminal", code: "onbuy.listing.rejected", messageForSeller: message };
  }
  return { kind: "ok", value: undefined };
}
