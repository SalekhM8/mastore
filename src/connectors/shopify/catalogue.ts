import { z } from "zod";
import { htmlToText } from "@/domain/catalogue/text";
import type { PushResult, RemoteListing, RemoteListingRef } from "@/domain/channels/types";
import type { ListingSnapshotValue } from "../contract";
import { gid, listingId, numericId, type ShopifyConfig } from "./config";
import { graphql, nowOf, toMajor, toMinor, type UserError, userErrorResult } from "./http";

/**
 * Products, variants and stock through the GraphQL Admin API. A Mastore listing is one variant; its
 * stock is the "available" quantity of the variant's inventory item at the one location Mastore
 * manages (the store's primary location, chosen at connect and kept with the credentials).
 *
 * Shopify counts an item only when its inventory item is "tracked". An untracked variant sells
 * without limit, so it imports as 1 and the first stock update from Mastore turns tracking on.
 */

const VARIANT_FIELDS = `
  id title sku price barcode
  selectedOptions { name value }
  inventoryItem {
    id tracked
    inventoryLevel(locationId: $loc) { id quantities(names: ["available"]) { name quantity } }
  }
  product {
    id title status createdAt isGiftCard
    variantsCount { count }
    featuredMedia { preview { image { url } } }
  }`;

const Quantity = z.object({ name: z.string(), quantity: z.coerce.number() }).passthrough();
const Variant = z
  .object({
    id: z.string(),
    title: z.string().nullish(),
    sku: z.string().nullish(),
    price: z.union([z.string(), z.number()]).nullish(),
    barcode: z.string().nullish(),
    selectedOptions: z.array(z.object({ name: z.string(), value: z.string() }).passthrough()).nullish(),
    inventoryItem: z
      .object({
        id: z.string(),
        tracked: z.boolean().nullish(),
        inventoryLevel: z
          .object({ id: z.string().nullish(), quantities: z.array(Quantity).nullish() })
          .passthrough()
          .nullish(),
      })
      .passthrough()
      .nullish(),
    product: z
      .object({
        id: z.string(),
        title: z.string().nullish(),
        status: z.string().nullish(),
        createdAt: z.string().nullish(),
        isGiftCard: z.boolean().nullish(),
        variantsCount: z.object({ count: z.coerce.number() }).passthrough().nullish(),
        featuredMedia: z
          .object({
            preview: z
              .object({ image: z.object({ url: z.string() }).passthrough().nullish() })
              .passthrough()
              .nullish(),
          })
          .passthrough()
          .nullish(),
      })
      .passthrough(),
  })
  .passthrough();
type VariantT = z.infer<typeof Variant>;

const PageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }).passthrough();

export interface NewProduct {
  readonly sku: string;
  readonly title: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly photoUrls: readonly string[];
  readonly brand?: string;
  readonly barcode?: string;
  /** The listing Mastore ended on this shop for the same SKU, if any: it is brought back, not clashed with. */
  readonly previousListingId?: string;
}

export interface Changes {
  readonly title?: string;
  readonly description?: string;
  readonly priceMinor?: number;
}

export interface Details {
  readonly description?: string;
  readonly photoUrls: readonly string[];
  readonly brand?: string;
  readonly barcode?: string;
}

function shape(context: string): PushResult<never> {
  return { kind: "terminal", code: "shopify.shape", messageForSeller: `Shopify returned an unexpected ${context}.` };
}

const NOT_FOUND: PushResult<never> = {
  kind: "terminal",
  code: "shopify.not_found",
  messageForSeller: "Shopify could not find this product. It may have been deleted on Shopify.",
};

/** Plain text (as Mastore keeps descriptions) to the simple HTML Shopify shows. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Shopify product titles stop at 255 characters. */
export function shopifyTitle(title: string): string {
  const t = title.trim();
  return t.length <= 255 ? t : `${t.slice(0, 254).trimEnd()}…`;
}

/** A variant's listing title: the product's, then the variant's options ("Default Title" is no option). */
export function variantTitle(productTitle: string, variant: Pick<VariantT, "selectedOptions" | "title">): string {
  const values = (variant.selectedOptions ?? [])
    .filter((o) => !(o.name === "Title" && o.value === "Default Title"))
    .map((o) => o.value.trim())
    .filter(Boolean);
  return values.length > 0 ? `${productTitle} - ${values.join(" / ")}` : productTitle;
}

/** What a variant shows for sale at Mastore's location. */
/** In `quantities`: a variant Shopify keeps no count for. */
export const UNTRACKED = -1;

export function stockOf(v: Pick<VariantT, "inventoryItem">): number {
  const item = v.inventoryItem;
  if (!item) return 0;
  // Untracked: Shopify sells it without limit. There is at least one.
  if (item.tracked === false) return 1;
  // Not stocked at this location at all: none to sell from it.
  const available = item.inventoryLevel?.quantities?.find((q) => q.name === "available")?.quantity;
  return available === undefined ? 0 : Math.max(0, Math.trunc(available));
}

function statusOf(productStatus: string | null | undefined): RemoteListing["status"] {
  const s = (productStatus ?? "ACTIVE").toUpperCase();
  if (s === "ACTIVE") return "active";
  if (s === "ARCHIVED") return "ended";
  return "draft";
}

export function toRemote(v: VariantT): RemoteListing {
  const p = v.product;
  const photo = p.featuredMedia?.preview?.image?.url;
  const sku = v.sku?.trim();
  return {
    externalListingId: listingId(p.id, v.id),
    externalIds: {
      productId: numericId(p.id),
      variantId: numericId(v.id),
      ...(v.inventoryItem?.id ? { inventoryItemId: numericId(v.inventoryItem.id) } : {}),
      ...(sku ? { sku } : {}),
    },
    title: variantTitle(p.title ?? "", v),
    ...(sku ? { sku } : {}),
    quantity: stockOf(v),
    price: { amountMinor: toMinor(v.price), currency: "GBP" },
    // A gift card is not stock: it is left out of the import like a draft.
    status: p.isGiftCard ? "draft" : statusOf(p.status),
    photoUrls: photo ? [photo] : [],
  };
}

export class Catalogue {
  constructor(
    private readonly cfg: ShopifyConfig,
    private readonly shop: string,
    private readonly token: string,
    private readonly locationId: string,
  ) {}

  private q<T>(query: string, variables: Record<string, unknown>, context: string) {
    return graphql<T>(this.cfg, this.shop, this.token, query, variables, context);
  }

  private get loc(): string {
    return gid("Location", this.locationId);
  }

  async listPage(cursor?: string): Promise<PushResult<{ items: RemoteListing[]; nextCursor?: string }>> {
    const res = await this.q<{ productVariants?: { nodes?: unknown[]; pageInfo?: unknown } }>(
      `query Listings($loc: ID!, $after: String) {
        productVariants(first: 100, after: $after, sortKey: ID) {
          pageInfo { hasNextPage endCursor }
          nodes { ${VARIANT_FIELDS} }
        }
      }`,
      { loc: this.loc, after: cursor ?? null },
      "product list",
    );
    if (res.kind !== "ok") return res;
    const items: RemoteListing[] = [];
    for (const raw of res.value.productVariants?.nodes ?? []) {
      const v = Variant.safeParse(raw);
      if (v.success) items.push(toRemote(v.data));
    }
    const page = PageInfo.safeParse(res.value.productVariants?.pageInfo);
    const next = page.success && page.data.hasNextPage ? (page.data.endCursor ?? undefined) : undefined;
    return { kind: "ok", value: next ? { items, nextCursor: next } : { items } };
  }

  /** Every variant of one product. Empty when the product is gone. */
  async variants(productId: string): Promise<PushResult<VariantT[]>> {
    const res = await this.q<{ product?: { variants?: { nodes?: unknown[] } } | null }>(
      `query Product($id: ID!, $loc: ID!) {
        product(id: $id) { variants(first: 100) { nodes { ${VARIANT_FIELDS} } } }
      }`,
      { id: gid("Product", productId), loc: this.loc },
      "product lookup",
    );
    if (res.kind !== "ok") return res;
    const out: VariantT[] = [];
    for (const raw of res.value.product?.variants?.nodes ?? []) {
      const v = Variant.safeParse(raw);
      if (v.success) out.push(v.data);
    }
    return { kind: "ok", value: out };
  }

  async variant(variantId: string): Promise<PushResult<VariantT | null>> {
    const res = await this.q<{ productVariant?: unknown }>(
      `query Variant($id: ID!, $loc: ID!) { productVariant(id: $id) { ${VARIANT_FIELDS} } }`,
      { id: gid("ProductVariant", variantId), loc: this.loc },
      "variant lookup",
    );
    if (res.kind !== "ok") return res;
    if (!res.value.productVariant) return { kind: "ok", value: null };
    const v = Variant.safeParse(res.value.productVariant);
    return v.success ? { kind: "ok", value: v.data } : shape("variant");
  }

  async snapshot(variantId: string): Promise<PushResult<ListingSnapshotValue>> {
    const v = await this.variant(variantId);
    if (v.kind !== "ok") return v;
    if (!v.value) return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    const r = toRemote(v.value);
    return {
      kind: "ok",
      value: {
        available: r.quantity,
        priceMinor: r.price.amountMinor,
        title: r.title,
        status: r.status === "active" ? "active" : "ended",
      },
    };
  }

  /** Live stock for many variants, 100 a call. A variant Shopify no longer has counts as 0. */
  async quantities(variantIds: readonly string[]): Promise<PushResult<Map<string, number>>> {
    const out = new Map<string, number>();
    for (let i = 0; i < variantIds.length; i += 100) {
      const chunk = variantIds.slice(i, i + 100);
      const res = await this.q<{ nodes?: unknown[] }>(
        `query Stock($ids: [ID!]!, $loc: ID!) {
          nodes(ids: $ids) { ... on ProductVariant { ${VARIANT_FIELDS} } }
        }`,
        { ids: chunk.map((id) => gid("ProductVariant", id)), loc: this.loc },
        "stock lookup",
      );
      if (res.kind !== "ok") return res;
      for (const raw of res.value.nodes ?? []) {
        const v = Variant.safeParse(raw);
        // Untracked: Shopify keeps no count, so its "1" must not be read as one by the drift check
        // (it would undo every sale of it as a seller's edit back to 1).
        if (v.success)
          out.set(numericId(v.data.id), v.data.inventoryItem?.tracked === false ? UNTRACKED : stockOf(v.data));
      }
    }
    for (const id of variantIds) if (!out.has(id)) out.set(id, 0);
    return { kind: "ok", value: out };
  }

  /**
   * Sets "available" at Mastore's location to exactly `quantity`. The write names the quantity it
   * expects to replace, so a sale landing in between is not overwritten; that case is read again and
   * retried once. Tracking is turned on, and the item stocked at the location, when they are not.
   */
  async setStock(variantId: string, quantity: number): Promise<PushResult> {
    const want = Math.max(0, Math.trunc(quantity));
    for (let attempt = 0; attempt < 2; attempt++) {
      const v = await this.variant(variantId);
      if (v.kind !== "ok") return v;
      const item = v.value?.inventoryItem;
      if (!v.value || !item) return NOT_FOUND;
      if (item.tracked === false) {
        const t = await this.q<{ inventoryItemUpdate?: { userErrors?: UserError[] } }>(
          `mutation Track($id: ID!) { inventoryItemUpdate(id: $id, input: { tracked: true }) { userErrors { field message } } }`,
          { id: item.id },
          "stock tracking",
        );
        if (t.kind !== "ok") return t;
        const errs = t.value.inventoryItemUpdate?.userErrors ?? [];
        if (errs.length > 0) return userErrorResult(errs, "stock tracking");
      }
      if (!item.inventoryLevel) {
        const a = await this.q<{ inventoryActivate?: { userErrors?: UserError[] } }>(
          `mutation Stock($item: ID!, $loc: ID!, $qty: Int!) {
            inventoryActivate(inventoryItemId: $item, locationId: $loc, available: $qty) { userErrors { field message } }
          }`,
          { item: item.id, loc: this.loc, qty: want },
          "stock update",
        );
        if (a.kind !== "ok") return a;
        const errs = a.value.inventoryActivate?.userErrors ?? [];
        return errs.length > 0 ? userErrorResult(errs, "stock update") : { kind: "ok", value: undefined };
      }
      const current =
        item.tracked === false
          ? null
          : (item.inventoryLevel.quantities?.find((q) => q.name === "available")?.quantity ?? null);
      if (current === want && item.tracked !== false) return { kind: "ok", value: undefined };
      const s = await this.q<{ inventorySetQuantities?: { userErrors?: UserError[] } }>(
        `mutation Set($input: InventorySetQuantitiesInput!, $key: String!) {
          inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { code field message } }
        }`,
        {
          input: {
            name: "available",
            reason: "correction",
            referenceDocumentUri: "mastore://stock-sync",
            quantities: [
              { inventoryItemId: item.id, locationId: this.loc, quantity: want, changeFromQuantity: current },
            ],
          },
          key: (this.cfg.uuid ?? (() => crypto.randomUUID()))(),
        },
        "stock update",
      );
      if (s.kind !== "ok") return s;
      const errs = s.value.inventorySetQuantities?.userErrors ?? [];
      if (errs.length === 0) return { kind: "ok", value: undefined };
      if (errs.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE")) {
        if (attempt === 0) continue;
        return { kind: "retryable", message: "Shopify stock changed while Mastore was updating it" };
      }
      return userErrorResult(errs, "stock update");
    }
    return { kind: "retryable", message: "Shopify stock changed while Mastore was updating it" };
  }

  async setPrice(productId: string, variantId: string, priceMinor: number): Promise<PushResult> {
    const res = await this.q<{ productVariantsBulkUpdate?: { userErrors?: UserError[] } }>(
      `mutation Price($product: ID!, $variants: [ProductVariantsBulkInput!]!) {
        productVariantsBulkUpdate(productId: $product, variants: $variants) { userErrors { field message } }
      }`,
      {
        product: gid("Product", productId),
        variants: [{ id: gid("ProductVariant", variantId), price: toMajor(priceMinor) }],
      },
      "price update",
    );
    if (res.kind !== "ok") return res;
    const errs = res.value.productVariantsBulkUpdate?.userErrors ?? [];
    return errs.length > 0 ? userErrorResult(errs, "price update") : { kind: "ok", value: undefined };
  }

  private async productUpdate(product: Record<string, unknown>, context: string): Promise<PushResult> {
    const res = await this.q<{ productUpdate?: { userErrors?: UserError[] } }>(
      `mutation Update($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { field message } } }`,
      { product },
      context,
    );
    if (res.kind !== "ok") return res;
    const errs = res.value.productUpdate?.userErrors ?? [];
    return errs.length > 0 ? userErrorResult(errs, context) : { kind: "ok", value: undefined };
  }

  /**
   * Title and description belong to the whole product, so they change only on a product with one
   * variant: for one variant of several, only its price is sent and its siblings are never rewritten.
   */
  async update(productId: string, variantId: string, c: Changes): Promise<PushResult> {
    if (c.title !== undefined || c.description !== undefined) {
      const v = await this.variant(variantId);
      if (v.kind !== "ok") return v;
      if (!v.value) return NOT_FOUND;
      if ((v.value.product.variantsCount?.count ?? 1) <= 1) {
        const fields: Record<string, unknown> = { id: gid("Product", productId) };
        if (c.title !== undefined) fields.title = shopifyTitle(c.title);
        if (c.description !== undefined) fields.descriptionHtml = textToHtml(c.description);
        const r = await this.productUpdate(fields, "listing update");
        if (r.kind !== "ok") return r;
      }
    }
    if (c.priceMinor !== undefined) return this.setPrice(productId, variantId, c.priceMinor);
    return { kind: "ok", value: undefined };
  }

  /** A variant with exactly this SKU, if the store has one. */
  private async bySku(sku: string): Promise<PushResult<VariantT | null>> {
    const res = await this.q<{ productVariants?: { nodes?: unknown[] } }>(
      `query BySku($loc: ID!, $q: String!) { productVariants(first: 5, query: $q) { nodes { ${VARIANT_FIELDS} } } }`,
      { loc: this.loc, q: `sku:${JSON.stringify(sku)}` },
      "SKU check",
    );
    if (res.kind !== "ok") return res;
    for (const raw of res.value.productVariants?.nodes ?? []) {
      const v = Variant.safeParse(raw);
      if (v.success && v.data.sku === sku) return { kind: "ok", value: v.data };
    }
    return { kind: "ok", value: null };
  }

  /** The Online Store's publication: a product is not on the store's website until published there. */
  private async onlineStore(): Promise<string | null> {
    const res = await this.q<{ publications?: { nodes?: { id?: string; name?: string }[] } }>(
      `query Pubs { publications(first: 25) { nodes { id name } } }`,
      {},
      "sales channels",
    );
    if (res.kind !== "ok") return null;
    return res.value.publications?.nodes?.find((p) => p.name === "Online Store")?.id ?? null;
  }

  /**
   * One product with one variant, tracked and stocked at Mastore's location, then published to the
   * Online Store. Shopify does not insist SKUs are unique, so the SKU is looked up first: a product
   * Mastore made moments ago (a retry after a lost answer) is reused; any other is a clash to settle.
   */
  async create(n: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const existing = await this.bySku(n.sku);
    if (existing.kind !== "ok") return existing;
    if (existing.value && n.previousListingId && toRemote(existing.value).externalListingId === n.previousListingId)
      return this.revive(existing.value, n);
    if (existing.value) {
      const made = Date.parse(existing.value.product.createdAt ?? "");
      const recent = Number.isFinite(made) && nowOf(this.cfg).getTime() - made < 15 * 60_000;
      if (recent && existing.value.product.title === shopifyTitle(n.title)) {
        const r = toRemote(existing.value);
        return { kind: "ok", value: { externalListingId: r.externalListingId, externalIds: r.externalIds } };
      }
      return {
        kind: "terminal",
        code: "shopify.sku_exists",
        messageForSeller: `Your Shopify store already has a product with the SKU ${n.sku}. Give this product a different SKU, or import the Shopify one.`,
      };
    }
    const res = await this.q<{
      productSet?: {
        product?: { id?: string; variants?: { nodes?: { id?: string; inventoryItem?: { id?: string } }[] } } | null;
        userErrors?: UserError[];
      };
    }>(
      `mutation Create($input: ProductSetInput!) {
        productSet(synchronous: true, input: $input) {
          product { id variants(first: 1) { nodes { id inventoryItem { id } } } }
          userErrors { field message code }
        }
      }`,
      {
        input: {
          title: shopifyTitle(n.title),
          descriptionHtml: textToHtml(n.description),
          status: "ACTIVE",
          ...(n.brand ? { vendor: n.brand.slice(0, 255) } : {}),
          productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
          variants: [
            {
              optionValues: [{ optionName: "Title", name: "Default Title" }],
              price: toMajor(n.priceMinor),
              sku: n.sku,
              ...(n.barcode ? { barcodes: [{ value: n.barcode }] } : {}),
              inventoryItem: { tracked: true },
              inventoryQuantities: [
                { locationId: this.loc, name: "available", quantity: Math.max(0, Math.trunc(n.quantity)) },
              ],
            },
          ],
          ...(n.photoUrls.length > 0
            ? { files: n.photoUrls.slice(0, 20).map((url) => ({ originalSource: url, contentType: "IMAGE" })) }
            : {}),
        },
      },
      "new listing",
    );
    if (res.kind !== "ok") return res;
    const errs = res.value.productSet?.userErrors ?? [];
    if (errs.length > 0) return userErrorResult(errs, "new listing");
    const product = res.value.productSet?.product;
    const variant = product?.variants?.nodes?.[0];
    if (!product?.id || !variant?.id) return shape("new product");
    const store = await this.onlineStore();
    if (store) {
      // Best effort: the product exists either way, and the seller can add it to the Online Store in Shopify.
      await this.q(
        `mutation Publish($id: ID!, $pub: ID!) { publishablePublish(id: $id, input: [{ publicationId: $pub }]) { userErrors { field message } } }`,
        { id: product.id, pub: store },
        "publishing",
      );
    }
    return {
      kind: "ok",
      value: {
        externalListingId: listingId(product.id, variant.id),
        externalIds: {
          productId: numericId(product.id),
          variantId: numericId(variant.id),
          ...(variant.inventoryItem?.id ? { inventoryItemId: numericId(variant.inventoryItem.id) } : {}),
          sku: n.sku,
        },
      },
    };
  }

  /**
   * The product Mastore ended here earlier (archived, stock 0), published again: made active with the
   * seller's current title, description and price, its stock set, and put back on the Online Store.
   */
  private async revive(v: VariantT, n: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const r = toRemote(v);
    const productId = String(r.externalIds.productId);
    const variantId = String(r.externalIds.variantId);
    const fields: Record<string, unknown> = { id: gid("Product", productId), status: "ACTIVE" };
    if ((v.product.variantsCount?.count ?? 1) <= 1) {
      fields.title = shopifyTitle(n.title);
      fields.descriptionHtml = textToHtml(n.description);
    }
    const up = await this.productUpdate(fields, "listing relist");
    if (up.kind !== "ok") return up;
    const price = await this.setPrice(productId, variantId, n.priceMinor);
    if (price.kind !== "ok") return price;
    const stock = await this.setStock(variantId, Math.max(0, Math.trunc(n.quantity)));
    if (stock.kind !== "ok") return stock;
    const store = await this.onlineStore();
    if (store) {
      await this.q(
        `mutation Publish($id: ID!, $pub: ID!) { publishablePublish(id: $id, input: [{ publicationId: $pub }]) { userErrors { field message } } }`,
        { id: gid("Product", productId), pub: store },
        "publishing",
      );
    }
    return {
      kind: "ok",
      value: { externalListingId: r.externalListingId, externalIds: { ...r.externalIds, sku: n.sku } },
    };
  }

  /** Off sale: stock to zero, and a product with a single variant is archived as well. */
  async remove(productId: string, variantId: string): Promise<PushResult> {
    const v = await this.variant(variantId);
    if (v.kind !== "ok") return v;
    if (!v.value) return { kind: "ok", value: undefined };
    const zero = await this.setStock(variantId, 0);
    if (zero.kind !== "ok") return zero;
    if ((v.value.product.variantsCount?.count ?? 1) > 1) return zero;
    if ((v.value.product.status ?? "").toUpperCase() === "ARCHIVED") return zero;
    return this.productUpdate({ id: gid("Product", productId), status: "ARCHIVED" }, "listing removal");
  }

  async details(productId: string, variantId: string): Promise<PushResult<Details>> {
    const res = await this.q<{
      product?: {
        descriptionHtml?: string | null;
        vendor?: string | null;
        media?: { nodes?: { image?: { url?: string } | null }[] };
      } | null;
      productVariant?: { barcode?: string | null } | null;
    }>(
      `query Details($id: ID!, $variant: ID!) {
        product(id: $id) { descriptionHtml vendor media(first: 20) { nodes { ... on MediaImage { image { url } } } } }
        productVariant(id: $variant) { barcode }
      }`,
      { id: gid("Product", productId), variant: gid("ProductVariant", variantId) },
      "product details",
    );
    if (res.kind !== "ok") return res;
    const p = res.value.product;
    if (!p) return { kind: "ok", value: { photoUrls: [] } };
    const description = p.descriptionHtml ? htmlToText(p.descriptionHtml) : "";
    const photoUrls = (p.media?.nodes ?? [])
      .map((m) => m.image?.url)
      .filter((u): u is string => typeof u === "string" && u.length > 0);
    const barcode = res.value.productVariant?.barcode?.trim();
    return {
      kind: "ok",
      value: {
        ...(description ? { description } : {}),
        photoUrls,
        ...(p.vendor?.trim() ? { brand: p.vendor.trim() } : {}),
        ...(barcode ? { barcode } : {}),
      },
    };
  }
}
