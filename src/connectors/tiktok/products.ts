import { htmlToText } from "@/domain/catalogue/text";
import type { Page, PushResult, RemoteListing } from "@/domain/channels/types";
import { type TikTokConfig, V } from "./config";
import { call, fetcher, unwrap } from "./http";
import { CreatedProduct, ProductDetail, ProductSearch, UploadedImage, Warehouses } from "./schemas";

/**
 * TikTok Shop products. A product has SKUs; stock is keyed (SKU, warehouse). Every submission is
 * audited asynchronously: a 200 means accepted for review, and the live state comes from getProduct.
 * Images must be uploaded to TikTok first and referenced by URI.
 */

export interface Shop {
  readonly token: string;
  readonly cipher: string;
}

export interface Snapshot {
  readonly productId: string;
  readonly title: string;
  readonly status: string;
  readonly skuId?: string;
  readonly sellerSku?: string;
  readonly warehouseId?: string;
  readonly available: number;
  readonly priceMinor: number;
  readonly photoUrls: readonly string[];
  /** Only on a product read: the description as plain text, the brand and the barcode. */
  readonly details?: { readonly description?: string; readonly brand?: string; readonly barcode?: string };
  /** Why TikTok's product review turned it down, and what TikTok suggests. Only on a product read. */
  readonly rejection?: { readonly reasons: readonly string[]; readonly suggestions: readonly string[] };
}

const REJECTED_BADGE = "Rejected by TikTok";

/**
 * TikTok's review text arrives as HTML with policy links and boilerplate ("For more details...",
 * "To learn about best practices, click here"). Keep the first few plain sentences that say what is
 * wrong or what to change, without tags, links or the pointers to TikTok's help pages.
 */
function readable(text: string, max: number): string[] {
  const plain = text
    .replace(/<a\b[^>]*>[\s\S]*?<\/a>/gi, " ")
    .replace(/<br\s*\/?>/gi, ". ")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  return plain
    .split(/(?<=[.!?:])\s+|\.\s*\.\s*/)
    .map((x) => x.replace(/[\s.:]+$/, "").trim())
    .filter(
      (x) => x.length > 3 && !/click here|for more details|learn about|please review|guidelines|best practice/i.test(x),
    )
    .slice(0, max)
    .map((x) => `${x}.`);
}

/**
 * TikTok's product review in Mastore's words. Every new product and every edit is reviewed; PENDING
 * means in review, FAILED means turned down, with TikTok's reasons when the product was read in full.
 */
export function reviewOf(s: Pick<Snapshot, "status" | "rejection">): {
  state: "processing" | "live" | "problem";
  message?: string;
  badge?: string;
} {
  if (s.status === "PENDING") return { state: "processing" };
  if (s.status !== "FAILED") return { state: "live" };
  const reasons = [...new Set((s.rejection?.reasons ?? []).flatMap((t) => readable(t, 1)))];
  const suggestions = [...new Set((s.rejection?.suggestions ?? []).flatMap((t) => readable(t, 2)))];
  const why = reasons.length > 0 ? ` ${reasons.join(" ")}` : "";
  const fix = suggestions.length > 0 ? ` TikTok suggests: ${suggestions.join(" ")}` : "";
  return {
    state: "problem",
    badge: REJECTED_BADGE,
    message: `TikTok turned this listing down, so buyers cannot see it.${why}${fix} Change it in Mastore and save: TikTok checks it again, and this page updates by itself.`,
  };
}

function toMinor(s: string | undefined): number {
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function toSnapshot(
  p: (typeof ProductDetail)["_output"] | (typeof ProductSearch)["_output"]["products"][number],
): Snapshot {
  const sku = p.skus[0];
  const inv = sku?.inventory ?? [];
  // A product in TikTok's review, or turned down by it, still holds the seller's stock; only switched-off
  // products have none to sell.
  const available = ["ACTIVATE", "PENDING", "FAILED"].includes(p.status ?? "")
    ? inv.reduce((sum, i) => sum + (i.quantity ?? 0), 0)
    : 0;
  const images = "main_images" in p ? p.main_images.flatMap((i) => i.urls.slice(0, 1)) : [];
  const failed = "audit_failed_reasons" in p ? p.audit_failed_reasons : [];
  const text = "description" in p && p.description ? htmlToText(p.description) : "";
  const brand = "brand" in p ? p.brand?.name?.trim() : undefined;
  const barcode = sku?.identifier_code?.code?.replace(/\s/g, "");
  return {
    productId: p.id,
    title: p.title ?? "",
    status: p.status ?? "",
    ...(sku ? { skuId: sku.id } : {}),
    ...(sku?.seller_sku ? { sellerSku: sku.seller_sku } : {}),
    ...(inv[0]?.warehouse_id ? { warehouseId: inv[0].warehouse_id } : {}),
    available,
    priceMinor: toMinor(sku?.price?.sale_price ?? sku?.price?.tax_exclusive_price),
    photoUrls: images,
    ...("description" in p
      ? {
          details: {
            ...(text ? { description: text } : {}),
            ...(brand ? { brand } : {}),
            ...(barcode ? { barcode } : {}),
          },
        }
      : {}),
    ...(failed.length > 0
      ? {
          rejection: {
            reasons: failed.flatMap((f) => f.reasons),
            suggestions: failed.flatMap((f) => f.suggestions),
          },
        }
      : {}),
  };
}

export function snapshotToRemote(s: Snapshot): RemoteListing {
  return {
    externalListingId: s.productId,
    externalIds: {
      productId: s.productId,
      ...(s.skuId ? { skuId: s.skuId } : {}),
      ...(s.warehouseId ? { warehouseId: s.warehouseId } : {}),
      ...(s.sellerSku ? { sellerSku: s.sellerSku } : {}),
    },
    title: s.title || s.productId,
    ...(s.sellerSku ? { sku: s.sellerSku } : {}),
    quantity: s.available,
    price: { amountMinor: s.priceMinor, currency: "GBP" },
    ...(s.status === "PENDING" || s.status === "FAILED"
      ? { review: reviewOf(s) as { state: "processing" | "problem"; message?: string; badge?: string } }
      : {}),
    status:
      s.status === "ACTIVATE" || s.status === "PENDING" || s.status === "FAILED"
        ? "active"
        : s.status === "DRAFT"
          ? "draft"
          : s.status === "SELLER_DEACTIVATED" || s.status === "PLATFORM_DEACTIVATED"
            ? "active"
            : "ended",
    photoUrls: s.photoUrls,
  };
}

export async function getProduct(cfg: TikTokConfig, shop: Shop, productId: string): Promise<PushResult<Snapshot>> {
  const res = await call(cfg, {
    method: "GET",
    path: `/product/${V}/products/${encodeURIComponent(productId)}`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: { return_under_review_version: "false" },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "product lookup");
  if (data.kind !== "ok") return data;
  const parsed = ProductDetail.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.product.shape",
      messageForSeller: "TikTok Shop returned an unexpected product.",
    };
  }
  return { kind: "ok", value: toSnapshot(parsed.data) };
}

const PAGE = 100;

export async function searchProducts(
  cfg: TikTokConfig,
  shop: Shop,
  pageToken?: string,
): Promise<PushResult<Page<RemoteListing>>> {
  const res = await call(cfg, {
    method: "POST",
    path: `/product/${V}/products/search`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: { page_size: String(PAGE), ...(pageToken ? { page_token: pageToken } : {}) },
    json: {},
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "product search");
  if (data.kind !== "ok") return data;
  const parsed = ProductSearch.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.search.shape",
      messageForSeller: "TikTok Shop returned an unexpected product page.",
    };
  }
  const items = parsed.data.products.filter((p) => p.status !== "DELETED").map((p) => snapshotToRemote(toSnapshot(p)));
  const next = parsed.data.next_page_token;
  return { kind: "ok", value: { items, ...(next ? { nextCursor: next } : {}) } };
}

/** The shop's default sales warehouse, where seller-fulfilled stock lives. */
export async function defaultWarehouse(cfg: TikTokConfig, shop: Shop): Promise<PushResult<string>> {
  const res = await call(cfg, {
    method: "GET",
    path: `/logistics/${V}/warehouses`,
    token: shop.token,
    shopCipher: shop.cipher,
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "warehouse lookup");
  if (data.kind !== "ok") return data;
  const parsed = Warehouses.safeParse(data.value);
  const list = parsed.success ? parsed.data.warehouses.filter((w) => w.effect_status !== "DISABLED") : [];
  const chosen = list.find((w) => w.is_default) ?? list.find((w) => w.type === "SALES_WAREHOUSE") ?? list[0];
  if (!chosen) {
    return {
      kind: "terminal",
      code: "tiktok.no_warehouse",
      messageForSeller:
        "This TikTok Shop has no warehouse set up. Add a pickup address in Seller Center, then publish again.",
    };
  }
  return { kind: "ok", value: chosen.id };
}

export function updateInventory(
  cfg: TikTokConfig,
  shop: Shop,
  productId: string,
  skuId: string,
  warehouseId: string,
  quantity: number,
): Promise<PushResult> {
  return simple(
    cfg,
    shop,
    "POST",
    `/product/${V}/products/${encodeURIComponent(productId)}/inventory/update`,
    {
      skus: [{ id: skuId, inventory: [{ warehouse_id: warehouseId, quantity }] }],
    },
    "quantity update",
  );
}

export function updatePrice(
  cfg: TikTokConfig,
  shop: Shop,
  productId: string,
  skuId: string,
  priceMinor: number,
): Promise<PushResult> {
  return simple(
    cfg,
    shop,
    "POST",
    `/product/${V}/products/${encodeURIComponent(productId)}/prices/update`,
    {
      skus: [{ id: skuId, price: { amount: (priceMinor / 100).toFixed(2), currency: "GBP" } }],
    },
    "price update",
  );
}

export function deactivate(cfg: TikTokConfig, shop: Shop, productId: string): Promise<PushResult> {
  return simple(
    cfg,
    shop,
    "POST",
    `/product/${V}/products/deactivate`,
    { product_ids: [productId] },
    "listing removal",
  );
}

export function activate(cfg: TikTokConfig, shop: Shop, productId: string): Promise<PushResult> {
  return simple(
    cfg,
    shop,
    "POST",
    `/product/${V}/products/activate`,
    { product_ids: [productId] },
    "listing activation",
  );
}

async function simple(
  cfg: TikTokConfig,
  shop: Shop,
  method: "POST" | "PUT" | "DELETE",
  path: string,
  json: unknown,
  context: string,
): Promise<PushResult> {
  const res = await call(cfg, { method, path, token: shop.token, shopCipher: shop.cipher, json });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, context);
  return data.kind === "ok" ? { kind: "ok", value: undefined } : data;
}

/** Upload one photo from a URL. TikTok returns a URI the product payload references. */
export async function uploadImage(cfg: TikTokConfig, shop: Shop, url: string): Promise<PushResult<string>> {
  let bytes: Blob;
  try {
    const img = await fetcher(cfg)(url);
    if (!img.ok) {
      return {
        kind: "terminal",
        code: "tiktok.image.fetch",
        messageForSeller: `The photo at ${url} could not be downloaded.`,
      };
    }
    bytes = await img.blob();
  } catch {
    return { kind: "retryable", message: `Photo download failed for ${url}` };
  }
  const fd = new FormData();
  fd.set("data", bytes, "image.jpg");
  fd.set("use_case", "MAIN_IMAGE");
  const res = await call(cfg, {
    method: "POST",
    path: `/product/${V}/images/upload`,
    token: shop.token,
    multipart: fd,
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "photo upload");
  if (data.kind !== "ok") return data;
  const parsed = UploadedImage.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.image.shape",
      messageForSeller: "TikTok Shop returned an unexpected upload response.",
    };
  }
  return { kind: "ok", value: parsed.data.uri };
}

export interface ProductDraft {
  readonly sku: string;
  readonly title: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly categoryId: string;
  readonly brandId?: string;
  readonly imageUris: readonly string[];
  readonly warehouseId: string;
  readonly preOwned: boolean;
  readonly weightKg: number;
  readonly sizeCm: { readonly length: number; readonly width: number; readonly height: number };
  readonly productAttributes?: readonly { id: string; values: readonly ({ id: string } | { name: string })[] }[];
}

export async function createProduct(
  cfg: TikTokConfig,
  shop: Shop,
  draft: ProductDraft,
): Promise<PushResult<{ productId: string; skuId: string; warnings: readonly string[] }>> {
  const body = {
    save_mode: "LISTING",
    title: draft.title.slice(0, 255),
    description: draft.description.slice(0, 10_000),
    category_id: draft.categoryId,
    ...(draft.brandId ? { brand_id: draft.brandId } : {}),
    main_images: draft.imageUris.map((uri) => ({ uri })),
    skus: [
      {
        seller_sku: draft.sku,
        price: { amount: (draft.priceMinor / 100).toFixed(2), currency: "GBP" },
        inventory: [{ warehouse_id: draft.warehouseId, quantity: draft.quantity }],
      },
    ],
    package_weight: { value: draft.weightKg.toFixed(2), unit: "KILOGRAM" },
    package_dimensions: {
      length: String(draft.sizeCm.length),
      width: String(draft.sizeCm.width),
      height: String(draft.sizeCm.height),
      unit: "CENTIMETER",
    },
    is_cod_allowed: false,
    is_pre_owned: draft.preOwned,
    ...(draft.productAttributes?.length ? { product_attributes: draft.productAttributes } : {}),
  };
  const res = await call(cfg, {
    method: "POST",
    path: `/product/${V}/products`,
    token: shop.token,
    shopCipher: shop.cipher,
    json: body,
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "listing");
  if (data.kind !== "ok") return data;
  const parsed = CreatedProduct.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.create.shape",
      messageForSeller: "TikTok Shop returned an unexpected listing response.",
    };
  }
  const skuId = parsed.data.skus[0]?.id;
  if (!skuId) {
    return {
      kind: "terminal",
      code: "tiktok.create.no_sku",
      messageForSeller: "TikTok Shop created the product without a SKU.",
    };
  }
  return {
    kind: "ok",
    value: { productId: parsed.data.product_id, skuId, warnings: parsed.data.warnings.map((w) => w.message) },
  };
}

export interface ProductChanges {
  readonly title?: string;
  readonly description?: string;
  readonly imageUris?: readonly string[];
}

/** Partial edit: only the fields given change. Any edit puts the product back through audit. */
export function partialEdit(
  cfg: TikTokConfig,
  shop: Shop,
  productId: string,
  changes: ProductChanges,
): Promise<PushResult> {
  const body = {
    ...(changes.title ? { title: changes.title.slice(0, 255) } : {}),
    ...(changes.description ? { description: changes.description.slice(0, 10_000) } : {}),
    ...(changes.imageUris && changes.imageUris.length > 0
      ? { main_images: changes.imageUris.map((uri) => ({ uri })) }
      : {}),
  };
  if (Object.keys(body).length === 0) return Promise.resolve({ kind: "ok", value: undefined });
  return simple(
    cfg,
    shop,
    "POST",
    `/product/${V}/products/${encodeURIComponent(productId)}/partial_edit`,
    body,
    "listing update",
  );
}
