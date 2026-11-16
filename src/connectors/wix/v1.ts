import { z } from "zod";
import { htmlToText } from "@/domain/catalogue/text";
import type { PushResult, RemoteListing, RemoteListingRef } from "@/domain/channels/types";
import type { ListingSnapshotValue } from "../contract";
import {
  type Catalogue,
  type Changes,
  type Details,
  type NewProduct,
  textToHtml,
  uncounted,
  variantTitle,
  wixName,
} from "./catalogue";
import { listingId, NO_VARIANT, type WixConfig } from "./config";
import { sendJson, toMinor } from "./http";

/**
 * Wix's first catalogue. A product owns its stock setting ("is this product counted?") and holds
 * its variants; a product with no variants has one stand-in variant with an all-zero id. Prices are
 * numbers in pounds. Reads live under /stores-reader, writes under /stores.
 *
 * The one trap: every stock update must say `trackQuantity: true`. Leaving it out is read as false
 * and stops Wix counting the whole product.
 */

const PAGE = 100;

const PriceData = z.object({ price: z.coerce.number().optional() }).passthrough();
const Media = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.string().optional(),
            image: z.object({ url: z.string().optional() }).passthrough().optional(),
            mediaType: z.string().optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();
const Variant = z
  .object({
    id: z.string(),
    choices: z.record(z.string(), z.string()).optional(),
    variant: z
      .object({ priceData: PriceData.optional(), sku: z.string().optional(), visible: z.boolean().optional() })
      .passthrough()
      .optional(),
    stock: z
      .object({
        trackQuantity: z.boolean().optional(),
        quantity: z.coerce.number().optional(),
        inStock: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
const Product = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    description: z.string().optional(),
    sku: z.string().optional(),
    visible: z.boolean().optional(),
    brand: z.string().optional(),
    numericId: z.union([z.string(), z.number()]).optional(),
    manageVariants: z.boolean().optional(),
    priceData: PriceData.optional(),
    price: PriceData.optional(),
    stock: z
      .object({
        trackInventory: z.boolean().optional(),
        quantity: z.coerce.number().optional(),
        inStock: z.boolean().optional(),
      })
      .passthrough()
      .optional(),
    media: Media.optional(),
    variants: z.array(Variant).optional(),
  })
  .passthrough();
type ProductT = z.infer<typeof Product>;
const ProductsPage = z.object({ products: z.array(z.unknown()).default([]) }).passthrough();

function photos(p: ProductT): string[] {
  return (p.media?.items ?? [])
    .filter((m) => (m.mediaType ?? "image") === "image")
    .map((m) => m.image?.url)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
}

/** A product's variants as Wix returns them, or the stand-in variant built from the product itself. */
function variantsOf(p: ProductT) {
  if (p.variants && p.variants.length > 0) return p.variants;
  return [
    {
      id: NO_VARIANT,
      choices: {},
      variant: { priceData: p.priceData ?? p.price, sku: p.sku, visible: p.visible },
      stock: { trackQuantity: p.stock?.trackInventory, quantity: p.stock?.quantity, inStock: p.stock?.inStock },
    },
  ];
}

function quantityOf(p: ProductT, v: ReturnType<typeof variantsOf>[number]): number {
  const tracked = v.stock?.trackQuantity ?? p.stock?.trackInventory ?? false;
  if (!tracked) return uncounted(v.stock?.inStock);
  return Math.max(0, Math.trunc(v.stock?.quantity ?? 0));
}

function toListings(p: ProductT): RemoteListing[] {
  const pics = photos(p);
  return variantsOf(p).map((v) => {
    const sku = (p.manageVariants ? v.variant?.sku : p.sku) || v.variant?.sku || p.sku || undefined;
    const price = v.variant?.priceData?.price ?? p.priceData?.price ?? p.price?.price ?? 0;
    return {
      externalListingId: listingId(p.id, v.id),
      externalIds: { productId: p.id, variantId: v.id, catalog: "v1", ...(sku ? { sku } : {}) },
      title: variantTitle(p.name ?? "", Object.values(v.choices ?? {})),
      ...(sku ? { sku } : {}),
      quantity: quantityOf(p, v),
      price: { amountMinor: toMinor(price), currency: "GBP" as const },
      // A product hidden on the site is not on sale; neither is a variant the seller has hidden.
      status: p.visible === false || v.variant?.visible === false ? ("draft" as const) : ("active" as const),
      photoUrls: pics,
    };
  });
}

function shape(context: string): PushResult<never> {
  return { kind: "terminal", code: "wix.v1.shape", messageForSeller: `Wix returned an unexpected ${context}.` };
}

export class V1Catalogue implements Catalogue {
  constructor(
    private readonly cfg: WixConfig,
    private readonly token: string,
  ) {}

  private async query(filter: Record<string, unknown>, limit = PAGE): Promise<PushResult<ProductT[]>> {
    const res = await sendJson(
      this.cfg,
      this.token,
      "POST",
      "/stores-reader/v1/products/query",
      {
        // Wix wants the filter and the sort as JSON text here, not as objects.
        query: { paging: { limit }, filter: JSON.stringify(filter), sort: JSON.stringify([{ numericId: "asc" }]) },
        includeVariants: true,
        includeHiddenProducts: true,
      },
      "product list",
    );
    if (res.kind !== "ok") return res;
    const page = ProductsPage.safeParse(res.value);
    if (!page.success) return shape("product list");
    const out: ProductT[] = [];
    for (const raw of page.data.products) {
      const p = Product.safeParse(raw);
      if (p.success) out.push(p.data);
    }
    return { kind: "ok", value: out };
  }

  private async product(productId: string): Promise<PushResult<ProductT | null>> {
    const r = await this.query({ id: productId }, 1);
    if (r.kind !== "ok") return r;
    return { kind: "ok", value: r.value[0] ?? null };
  }

  /** Walks the catalogue by Wix's own running number, which stays reliable past 10,000 products. */
  async listPage(cursor?: string): Promise<PushResult<{ items: RemoteListing[]; nextCursor?: string }>> {
    const after = cursor && /^\d+$/.test(cursor) ? cursor : "0";
    const r = await this.query({ numericId: { $gt: Number(after) } });
    if (r.kind !== "ok") return r;
    const items = r.value.flatMap(toListings);
    const last = r.value[r.value.length - 1]?.numericId;
    return {
      kind: "ok",
      value: r.value.length === PAGE && last !== undefined ? { items, nextCursor: String(last) } : { items },
    };
  }

  async getListings(productId: string): Promise<PushResult<RemoteListing[]>> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    return { kind: "ok", value: p.value ? toListings(p.value) : [] };
  }

  async snapshot(productId: string, variantId: string): Promise<PushResult<ListingSnapshotValue>> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    const hit = p.value ? toListings(p.value).find((l) => l.externalIds.variantId === variantId) : undefined;
    if (!hit) return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    return {
      kind: "ok",
      value: {
        available: hit.quantity,
        priceMinor: hit.price.amountMinor,
        title: hit.title,
        status: hit.status === "active" ? "active" : "ended",
      },
    };
  }

  async quantities(ids: readonly { productId: string; variantId: string }[]): Promise<PushResult<Map<string, number>>> {
    const out = new Map<string, number>();
    const products = [...new Set(ids.map((i) => i.productId))];
    for (let i = 0; i < products.length; i += PAGE) {
      const r = await this.query({ id: { $hasSome: products.slice(i, i + PAGE) } });
      if (r.kind !== "ok") return r;
      for (const l of r.value.flatMap(toListings)) out.set(l.externalListingId, l.quantity);
    }
    // A listing Wix no longer has is worth nothing there.
    for (const i of ids)
      if (!out.has(listingId(i.productId, i.variantId))) out.set(listingId(i.productId, i.variantId), 0);
    return { kind: "ok", value: out };
  }

  async setStock(productId: string, variantId: string, quantity: number): Promise<PushResult> {
    const res = await sendJson(
      this.cfg,
      this.token,
      "PATCH",
      `/stores/v2/inventoryItems/product/${encodeURIComponent(productId)}`,
      {
        inventoryItem: {
          productId,
          // Always sent: left out, Wix reads it as false and stops counting the whole product.
          trackQuantity: true,
          variants: [{ variantId, quantity: Math.max(0, Math.trunc(quantity)) }],
        },
      },
      "stock update",
    );
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  async setPrice(productId: string, variantId: string, priceMinor: number): Promise<PushResult> {
    const price = priceMinor / 100;
    const res =
      variantId === NO_VARIANT
        ? await sendJson(
            this.cfg,
            this.token,
            "PATCH",
            `/stores/v1/products/${encodeURIComponent(productId)}`,
            { product: { priceData: { price } } },
            "price update",
          )
        : await sendJson(
            this.cfg,
            this.token,
            "PATCH",
            `/stores/v1/products/${encodeURIComponent(productId)}/variants`,
            { variants: [{ variantIds: [variantId], price }] },
            "price update",
          );
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  /**
   * Name, description and photos belong to the whole Wix product. They are changed only for a
   * product with no variants: for one variant of several, changing them would rewrite its siblings.
   */
  async update(productId: string, variantId: string, c: Changes): Promise<PushResult> {
    if (variantId === NO_VARIANT) {
      const product: Record<string, unknown> = {};
      if (c.title !== undefined) product.name = wixName(c.title);
      if (c.description !== undefined) product.description = textToHtml(c.description).slice(0, 8000);
      if (c.priceMinor !== undefined) product.priceData = { price: c.priceMinor / 100 };
      if (Object.keys(product).length > 0) {
        const res = await sendJson(
          this.cfg,
          this.token,
          "PATCH",
          `/stores/v1/products/${encodeURIComponent(productId)}`,
          { product },
          "listing update",
        );
        if (res.kind !== "ok") return res;
      }
      if (c.photoUrls && c.photoUrls.length > 0) {
        const swapped = await this.replacePhotos(productId, c.photoUrls);
        if (swapped.kind !== "ok") return swapped;
      }
      return { kind: "ok", value: undefined };
    }
    if (c.priceMinor !== undefined) return this.setPrice(productId, variantId, c.priceMinor);
    return { kind: "ok", value: undefined };
  }

  private async replacePhotos(productId: string, urls: readonly string[]): Promise<PushResult> {
    const base = `/stores/v1/products/${encodeURIComponent(productId)}/media`;
    // An empty list of ids clears the gallery, so the new photos arrive in the seller's order.
    const cleared = await sendJson(this.cfg, this.token, "POST", `${base}/delete`, { mediaIds: [] }, "photo update");
    if (cleared.kind !== "ok") return cleared;
    return this.addPhotos(productId, urls);
  }

  private async addPhotos(productId: string, urls: readonly string[]): Promise<PushResult> {
    if (urls.length === 0) return { kind: "ok", value: undefined };
    const res = await sendJson(
      this.cfg,
      this.token,
      "POST",
      `/stores/v1/products/${encodeURIComponent(productId)}/media`,
      { media: urls.slice(0, 50).map((url) => ({ url })) },
      "photo upload",
    );
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  /**
   * Wix cannot take stock when a product is created here, so it is three calls: the product, its
   * stock, its photos. If the stock call fails the new product is taken down again, because a
   * product Wix is not counting would sell without limit.
   */
  async create(p: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const made = await sendJson(
      this.cfg,
      this.token,
      "POST",
      "/stores/v1/products",
      {
        product: {
          name: wixName(p.title),
          productType: "physical",
          description: textToHtml(p.description).slice(0, 8000),
          priceData: { price: p.priceMinor / 100 },
          sku: p.sku.slice(0, 40),
          visible: true,
          ...(p.brand ? { brand: p.brand.slice(0, 50) } : {}),
        },
      },
      "new listing",
    );
    if (made.kind !== "ok") return made;
    const id = (made.value as { product?: { id?: unknown } } | undefined)?.product?.id;
    if (typeof id !== "string" || !id) return shape("new product");
    const stocked = await this.setStock(id, NO_VARIANT, p.quantity);
    if (stocked.kind !== "ok") {
      await sendJson(
        this.cfg,
        this.token,
        "DELETE",
        `/stores/v1/products/${encodeURIComponent(id)}`,
        undefined,
        "clean-up",
      );
      return stocked.kind === "terminal"
        ? {
            kind: "retryable",
            message: `Wix did not accept the stock for the new product: ${stocked.messageForSeller}`,
          }
        : stocked;
    }
    // Photos failing does not undo the listing: it is live and counted, and an edit sends them again.
    await this.addPhotos(id, p.photoUrls);
    return {
      kind: "ok",
      value: {
        externalListingId: listingId(id, NO_VARIANT),
        externalIds: { productId: id, variantId: NO_VARIANT, catalog: "v1", sku: p.sku },
      },
    };
  }

  /** Off sale: stock to zero, and a product with no variants is hidden from the site as well. */
  async remove(productId: string, variantId: string): Promise<PushResult> {
    const zero = await this.setStock(productId, variantId, 0);
    if (zero.kind === "terminal" && zero.code === "wix.not_found") return { kind: "ok", value: undefined };
    if (zero.kind !== "ok") return zero;
    if (variantId !== NO_VARIANT) return zero;
    const hidden = await sendJson(
      this.cfg,
      this.token,
      "PATCH",
      `/stores/v1/products/${encodeURIComponent(productId)}`,
      { product: { visible: false } },
      "delist",
    );
    return hidden.kind === "ok" ? { kind: "ok", value: undefined } : hidden;
  }

  async details(productId: string): Promise<PushResult<Details>> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    if (!p.value) return { kind: "ok", value: { photoUrls: [] } };
    const description = p.value.description ? htmlToText(p.value.description) : "";
    return {
      kind: "ok",
      value: {
        ...(description ? { description } : {}),
        photoUrls: photos(p.value),
        ...(p.value.brand ? { brand: p.value.brand } : {}),
      },
    };
  }
}
