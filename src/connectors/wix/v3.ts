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
import { listingId, type WixConfig } from "./config";
import { getJson, sendJson, toMajor, toMinor } from "./http";

/**
 * Wix's newer catalogue. Three things live apart here that the first catalogue kept together:
 * products, their variants (which the product list does not return), and stock, which is one
 * "inventory item" per variant per stock location. The online checkout only ever takes stock from
 * the site's default location, so that is the one count Mastore reads and writes.
 *
 * Every write carries the `revision` last read; Wix refuses a write made against an older one, and
 * the write is then read again and retried once.
 */

const Money = z.object({ amount: z.union([z.string(), z.number()]).optional() }).passthrough();
const Choice = z
  .object({
    optionChoiceIds: z
      .object({ optionId: z.string().optional(), choiceId: z.string().optional() })
      .passthrough()
      .optional(),
    optionChoiceNames: z.object({ choiceName: z.string().optional() }).passthrough().optional(),
  })
  .passthrough();
const ProductVariant = z
  .object({
    id: z.string(),
    sku: z.string().optional(),
    barcode: z.string().optional(),
    visible: z.boolean().optional(),
    choices: z.array(Choice).optional(),
    price: z.object({ actualPrice: Money.optional(), compareAtPrice: Money.optional() }).passthrough().optional(),
    inventoryStatus: z.object({ inStock: z.boolean().optional() }).passthrough().optional(),
    physicalProperties: z.record(z.string(), z.unknown()).optional(),
    revenueDetails: z.object({ cost: Money.optional() }).passthrough().optional(),
    digitalProperties: z
      .object({ digitalFile: z.object({ id: z.string().optional() }).passthrough().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
const MediaItem = z
  .object({
    mediaType: z.string().optional(),
    image: z.object({ url: z.string().optional() }).passthrough().optional(),
    url: z.string().optional(),
  })
  .passthrough();
const Product = z
  .object({
    id: z.string(),
    revision: z.union([z.string(), z.number()]).optional(),
    name: z.string().optional(),
    visible: z.boolean().optional(),
    plainDescription: z.string().optional(),
    brand: z.object({ name: z.string().optional() }).passthrough().nullish(),
    options: z.array(z.record(z.string(), z.unknown())).optional(),
    media: z
      .object({
        main: MediaItem.optional(),
        itemsInfo: z
          .object({ items: z.array(MediaItem).optional() })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .optional(),
    variantsInfo: z
      .object({ variants: z.array(ProductVariant).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
type ProductT = z.infer<typeof Product>;

/** A variant as the flat variants list returns it. */
const FlatVariant = z
  .object({
    variantId: z.string(),
    sku: z.string().optional(),
    visible: z.boolean().optional(),
    optionChoices: z.array(Choice).optional(),
    price: z.object({ actualPrice: Money.optional() }).passthrough().optional(),
    inventoryStatus: z.object({ inStock: z.boolean().optional() }).passthrough().optional(),
    productData: z.object({ productId: z.string() }).passthrough(),
  })
  .passthrough();

const InventoryItem = z
  .object({
    id: z.string(),
    revision: z.union([z.string(), z.number()]).optional(),
    productId: z.string().optional(),
    variantId: z.string().optional(),
    locationId: z.string().optional(),
    trackQuantity: z.boolean().optional(),
    quantity: z.coerce.number().optional(),
    inStock: z.boolean().optional(),
  })
  .passthrough();
type InventoryItemT = z.infer<typeof InventoryItem>;

const Paging = z
  .object({
    hasNext: z.boolean().optional(),
    cursors: z.object({ next: z.string().nullish() }).passthrough().nullish(),
  })
  .passthrough()
  .nullish();

function shape(context: string): PushResult<never> {
  return { kind: "terminal", code: "wix.v3.shape", messageForSeller: `Wix returned an unexpected ${context}.` };
}

function photos(p: ProductT): string[] {
  const items = p.media?.itemsInfo?.items ?? (p.media?.main ? [p.media.main] : []);
  return items
    .filter((m) => (m.mediaType ?? "IMAGE") === "IMAGE")
    .map((m) => m.image?.url ?? m.url)
    .filter((u): u is string => typeof u === "string" && u.length > 0);
}

function stockOf(item: InventoryItemT | undefined, inStockHint: boolean | undefined): number {
  // No row at all means the product was made without stock: Wix is not counting it.
  if (!item) return uncounted(inStockHint);
  if (item.trackQuantity === false || item.quantity === undefined) return uncounted(item.inStock ?? inStockHint);
  return Math.max(0, Math.trunc(item.quantity));
}

function isStaleRevision(r: PushResult<unknown>): boolean {
  if (r.kind === "retryable") return /conflicting change/.test(r.message);
  return r.kind === "terminal" && /revision/i.test(`${r.code} ${r.messageForSeller}`);
}

export class V3Catalogue implements Catalogue {
  private defaultLocation: string | null | undefined;

  constructor(
    private readonly cfg: WixConfig,
    private readonly token: string,
  ) {}

  private post(path: string, body: unknown, context: string) {
    return sendJson(this.cfg, this.token, "POST", path, body, context);
  }

  /** The stock location the online checkout sells from. Null when Wix would not say. */
  private async location(): Promise<string | null> {
    if (this.defaultLocation !== undefined) return this.defaultLocation;
    const res = await this.post("/stores/v3/locations/query", { query: {} }, "stock locations");
    let found: string | null = null;
    if (res.kind === "ok") {
      const list = (res.value as { storesLocations?: { id?: string; defaultLocation?: boolean }[] } | undefined)
        ?.storesLocations;
      found = list?.find((l) => l.defaultLocation)?.id ?? null;
    }
    this.defaultLocation = found;
    return found;
  }

  /** Every inventory row for some products, all pages. */
  private async inventory(filter: Record<string, unknown>): Promise<PushResult<InventoryItemT[]>> {
    const out: InventoryItemT[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const res = await this.post(
        "/stores/v3/inventory-items/query",
        { query: cursor ? { cursorPaging: { limit: 1000, cursor } } : { filter, cursorPaging: { limit: 1000 } } },
        "stock lookup",
      );
      if (res.kind !== "ok") return res;
      const body = res.value as { inventoryItems?: unknown[]; pagingMetadata?: unknown } | undefined;
      for (const raw of body?.inventoryItems ?? []) {
        const item = InventoryItem.safeParse(raw);
        if (item.success) out.push(item.data);
      }
      // This list has no "more to come" flag: there is another page for as long as it hands back a cursor.
      const next = Paging.safeParse(body?.pagingMetadata);
      cursor = next.success ? (next.data?.cursors?.next ?? undefined) : undefined;
      if (!cursor) break;
    }
    return { kind: "ok", value: out };
  }

  /** One row per variant: the default location's, or the only one there is. */
  private async pickRows(rows: readonly InventoryItemT[]): Promise<Map<string, InventoryItemT>> {
    const byVariant = new Map<string, InventoryItemT[]>();
    for (const r of rows) {
      if (!r.productId || !r.variantId) continue;
      const key = listingId(r.productId, r.variantId);
      byVariant.set(key, [...(byVariant.get(key) ?? []), r]);
    }
    const out = new Map<string, InventoryItemT>();
    let location: string | null | undefined;
    for (const [key, list] of byVariant) {
      const only = list[0];
      if (list.length === 1 && only) {
        out.set(key, only);
        continue;
      }
      location ??= await this.location();
      const chosen = list.find((r) => r.locationId === location);
      if (chosen) out.set(key, chosen);
    }
    return out;
  }

  private async product(productId: string, fields: readonly string[] = []): Promise<PushResult<ProductT | null>> {
    const qs = fields.map((f) => `fields=${f}`).join("&");
    const res = await getJson(
      this.cfg,
      this.token,
      `/stores/v3/products/${encodeURIComponent(productId)}${qs ? `?${qs}` : ""}`,
      "product lookup",
    );
    if (res.kind === "terminal" && res.code === "wix.not_found") return { kind: "ok", value: null };
    if (res.kind !== "ok") return res;
    const p = Product.safeParse((res.value as { product?: unknown } | undefined)?.product);
    return p.success ? { kind: "ok", value: p.data } : shape("product");
  }

  private listingsOf(p: ProductT, rows: Map<string, InventoryItemT>): RemoteListing[] {
    const pics = photos(p);
    return (p.variantsInfo?.variants ?? []).map((v) => {
      const key = listingId(p.id, v.id);
      const choices = (v.choices ?? []).map((c) => c.optionChoiceNames?.choiceName ?? "");
      return {
        externalListingId: key,
        externalIds: { productId: p.id, variantId: v.id, catalog: "v3", ...(v.sku ? { sku: v.sku } : {}) },
        title: variantTitle(p.name ?? "", choices),
        ...(v.sku ? { sku: v.sku } : {}),
        quantity: stockOf(rows.get(key), v.inventoryStatus?.inStock),
        price: { amountMinor: toMinor(v.price?.actualPrice?.amount), currency: "GBP" as const },
        status: p.visible === false || v.visible === false ? ("draft" as const) : ("active" as const),
        photoUrls: pics,
      };
    });
  }

  /**
   * One page of products, then their variants and their stock in two more calls, joined here.
   * Wix's product list never includes variants.
   */
  async listPage(cursor?: string): Promise<PushResult<{ items: RemoteListing[]; nextCursor?: string }>> {
    const res = await this.post(
      "/stores/v3/products/query",
      {
        // Asked for on every page: later pages come back without them otherwise.
        fields: ["MEDIA_ITEMS_INFO"],
        query: cursor
          ? { cursorPaging: { limit: 100, cursor } }
          : { sort: [{ fieldName: "createdDate", order: "ASC" }], cursorPaging: { limit: 100 } },
      },
      "product list",
    );
    if (res.kind !== "ok") return res;
    const body = res.value as { products?: unknown[]; pagingMetadata?: unknown } | undefined;
    const products: ProductT[] = [];
    for (const raw of body?.products ?? []) {
      const p = Product.safeParse(raw);
      if (p.success) products.push(p.data);
    }
    const paging = Paging.safeParse(body?.pagingMetadata);
    const next = paging.success && paging.data?.hasNext ? (paging.data.cursors?.next ?? undefined) : undefined;
    if (products.length === 0) return { kind: "ok", value: next ? { items: [], nextCursor: next } : { items: [] } };

    const ids = products.map((p) => p.id);
    const variants = new Map<string, z.infer<typeof FlatVariant>[]>();
    let vCursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const v = await this.post(
        "/stores/v3/products/query-variants",
        {
          query: vCursor
            ? { cursorPaging: { limit: 1000, cursor: vCursor } }
            : { filter: { "productData.productId": { $in: ids } }, cursorPaging: { limit: 1000 } },
        },
        "variant list",
      );
      if (v.kind !== "ok") return v;
      const vb = v.value as { variants?: unknown[]; pagingMetadata?: unknown } | undefined;
      for (const raw of vb?.variants ?? []) {
        const fv = FlatVariant.safeParse(raw);
        if (!fv.success) continue;
        const pid = fv.data.productData.productId;
        variants.set(pid, [...(variants.get(pid) ?? []), fv.data]);
      }
      const vp = Paging.safeParse(vb?.pagingMetadata);
      vCursor = vp.success && vp.data?.hasNext ? (vp.data.cursors?.next ?? undefined) : undefined;
      if (!vCursor) break;
    }
    const inv = await this.inventory({ productId: { $in: ids } });
    if (inv.kind !== "ok") return inv;
    const rows = await this.pickRows(inv.value);

    const items: RemoteListing[] = [];
    for (const p of products) {
      const pics = photos(p);
      for (const v of variants.get(p.id) ?? []) {
        const key = listingId(p.id, v.variantId);
        const choices = (v.optionChoices ?? []).map((c) => c.optionChoiceNames?.choiceName ?? "");
        items.push({
          externalListingId: key,
          externalIds: { productId: p.id, variantId: v.variantId, catalog: "v3", ...(v.sku ? { sku: v.sku } : {}) },
          title: variantTitle(p.name ?? "", choices),
          ...(v.sku ? { sku: v.sku } : {}),
          quantity: stockOf(rows.get(key), v.inventoryStatus?.inStock),
          price: { amountMinor: toMinor(v.price?.actualPrice?.amount), currency: "GBP" },
          status: p.visible === false || v.visible === false ? "draft" : "active",
          photoUrls: pics,
        });
      }
    }
    return { kind: "ok", value: next ? { items, nextCursor: next } : { items } };
  }

  private async loaded(
    productId: string,
    fields: readonly string[],
  ): Promise<PushResult<{ p: ProductT; rows: Map<string, InventoryItemT> } | null>> {
    const p = await this.product(productId, fields);
    if (p.kind !== "ok") return p;
    if (!p.value) return { kind: "ok", value: null };
    const inv = await this.inventory({ productId: { $in: [productId] } });
    if (inv.kind !== "ok") return inv;
    return { kind: "ok", value: { p: p.value, rows: await this.pickRows(inv.value) } };
  }

  async getListings(productId: string): Promise<PushResult<RemoteListing[]>> {
    const l = await this.loaded(productId, ["VARIANT_OPTION_CHOICE_NAMES", "MEDIA_ITEMS_INFO"]);
    if (l.kind !== "ok") return l;
    return { kind: "ok", value: l.value ? this.listingsOf(l.value.p, l.value.rows) : [] };
  }

  async snapshot(productId: string, variantId: string): Promise<PushResult<ListingSnapshotValue>> {
    const l = await this.loaded(productId, ["VARIANT_OPTION_CHOICE_NAMES"]);
    if (l.kind !== "ok") return l;
    const hit = l.value
      ? this.listingsOf(l.value.p, l.value.rows).find((x) => x.externalIds.variantId === variantId)
      : undefined;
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
    for (let i = 0; i < products.length; i += 100) {
      const inv = await this.inventory({ productId: { $in: products.slice(i, i + 100) } });
      if (inv.kind !== "ok") return inv;
      for (const [key, row] of await this.pickRows(inv.value)) out.set(key, stockOf(row, undefined));
    }
    for (const i of ids)
      if (!out.has(listingId(i.productId, i.variantId))) out.set(listingId(i.productId, i.variantId), 0);
    return { kind: "ok", value: out };
  }

  private async row(productId: string, variantId: string): Promise<PushResult<InventoryItemT | null>> {
    const inv = await this.inventory({ $and: [{ productId: { $eq: productId } }, { variantId: { $eq: variantId } }] });
    if (inv.kind !== "ok") return inv;
    const rows = await this.pickRows(inv.value);
    const picked = rows.get(listingId(productId, variantId)) ?? null;
    // Stocked at several locations and Wix would not say which one the checkout sells from: stop
    // and tell the seller, rather than guess a location or try to make a row that already exists.
    if (!picked && inv.value.some((r) => r.productId === productId && r.variantId === variantId)) {
      return {
        kind: "terminal",
        code: "wix.stock.location",
        messageForSeller:
          "This product is stocked at more than one location on Wix, and Wix did not say which one your online shop sells from. Set a default location under Inventory in your Wix dashboard, then try again.",
      };
    }
    return { kind: "ok", value: picked };
  }

  async setStock(productId: string, variantId: string, quantity: number): Promise<PushResult> {
    const want = Math.max(0, Math.trunc(quantity));
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = await this.row(productId, variantId);
      if (row.kind !== "ok") return row;
      if (!row.value) {
        // Never stocked: start counting it, at the default location.
        const made = await this.post(
          "/stores/v3/inventory-items",
          { inventoryItem: { productId, variantId, quantity: want } },
          "stock update",
        );
        if (made.kind === "ok") return { kind: "ok", value: undefined };
        // Someone made the row a moment ago: read it and set it.
        if (made.kind === "terminal" && /already_exists/.test(made.code)) continue;
        return made;
      }
      const res = await this.post(
        "/stores/v3/bulk/inventory-items/update",
        {
          inventoryItems: [
            { inventoryItem: { id: row.value.id, revision: String(row.value.revision ?? "1"), quantity: want } },
          ],
          reason: "MANUAL",
        },
        "stock update",
      );
      if (res.kind !== "ok") {
        if (isStaleRevision(res) && attempt === 0) continue;
        return res;
      }
      // This call answers 200 even when the one item in it failed.
      const result = (
        res.value as
          | { results?: { itemMetadata?: { success?: boolean; error?: { code?: string; description?: string } } }[] }
          | undefined
      )?.results?.[0]?.itemMetadata;
      if (result?.success !== false) return { kind: "ok", value: undefined };
      const code = result.error?.code ?? "";
      if (/INVALID_REVISION/i.test(code) && attempt === 0) continue;
      if (/INVALID_REVISION/i.test(code))
        return { kind: "retryable", message: "Wix stock changed while Mastore was updating it" };
      return {
        kind: "terminal",
        code: `wix.stock.${code.toLowerCase() || "refused"}`,
        messageForSeller: `Wix did not accept the stock update${result.error?.description ? `: ${result.error.description}` : "."}`,
      };
    }
    return { kind: "retryable", message: "Wix stock changed while Mastore was updating it" };
  }

  /** The parts of a product Wix insists are sent back whole whenever any variant changes. */
  private wholeVariants(p: ProductT, edit: (v: z.infer<typeof ProductVariant>) => string | undefined) {
    const options = (p.options ?? []).map((o) => {
      const settings = o.choicesSettings as { choices?: Record<string, unknown>[] } | undefined;
      return {
        id: o.id,
        name: o.name,
        optionRenderType: o.optionRenderType,
        choicesSettings: {
          choices: (settings?.choices ?? []).map((c) => ({
            choiceId: c.choiceId,
            name: c.name,
            choiceType: c.choiceType,
            ...(c.colorCode ? { colorCode: c.colorCode } : {}),
          })),
        },
      };
    });
    const variants = (p.variantsInfo?.variants ?? []).map((v) => {
      const actual = edit(v) ?? String(v.price?.actualPrice?.amount ?? "0");
      const compare = v.price?.compareAtPrice?.amount;
      // A "was" price below the new price is refused by Wix, so it is dropped.
      const keepCompare = compare !== undefined && Number(compare) > Number(actual);
      const fileId = v.digitalProperties?.digitalFile?.id;
      return {
        id: v.id,
        ...(v.visible === undefined ? {} : { visible: v.visible }),
        ...(v.sku ? { sku: v.sku } : {}),
        ...(v.barcode ? { barcode: v.barcode } : {}),
        ...(fileId
          ? { digitalProperties: { digitalFile: { id: fileId } } }
          : { physicalProperties: v.physicalProperties ?? {} }),
        choices: (v.choices ?? []).map((c) => ({ optionChoiceIds: c.optionChoiceIds })),
        price: {
          actualPrice: { amount: actual },
          ...(keepCompare ? { compareAtPrice: { amount: String(compare) } } : {}),
        },
        ...(v.revenueDetails?.cost?.amount !== undefined
          ? { revenueDetails: { cost: { amount: String(v.revenueDetails.cost.amount) } } }
          : {}),
      };
    });
    return { options, variantsInfo: { variants } };
  }

  private async patch(productId: string, build: (p: ProductT) => Record<string, unknown> | null): Promise<PushResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const p = await this.product(productId);
      if (p.kind !== "ok") return p;
      if (!p.value) {
        return {
          kind: "terminal",
          code: "wix.not_found",
          messageForSeller: "Wix could not find this product. It may have been deleted on Wix.",
        };
      }
      const fields = build(p.value);
      if (!fields) return { kind: "ok", value: undefined };
      const res = await sendJson(
        this.cfg,
        this.token,
        "PATCH",
        `/stores/v3/products/${encodeURIComponent(productId)}`,
        { product: { id: productId, revision: String(p.value.revision ?? "1"), ...fields } },
        "listing update",
      );
      if (res.kind === "ok") return { kind: "ok", value: undefined };
      if (isStaleRevision(res) && attempt === 0) continue;
      return res;
    }
    return { kind: "retryable", message: "Wix product changed while Mastore was updating it" };
  }

  async setPrice(productId: string, variantId: string, priceMinor: number): Promise<PushResult> {
    return this.patch(productId, (p) => {
      if (!(p.variantsInfo?.variants ?? []).some((v) => v.id === variantId)) return null;
      return this.wholeVariants(p, (v) => (v.id === variantId ? toMajor(priceMinor) : undefined));
    });
  }

  /** Name, description and photos are the whole product's, so they change only when it has one variant. */
  async update(productId: string, variantId: string, c: Changes): Promise<PushResult> {
    return this.patch(productId, (p) => {
      const variants = p.variantsInfo?.variants ?? [];
      const single = variants.length <= 1;
      const fields: Record<string, unknown> = {};
      if (single && c.title !== undefined) fields.name = wixName(c.title);
      if (single && c.description !== undefined) fields.plainDescription = textToHtml(c.description).slice(0, 16000);
      if (single && c.photoUrls && c.photoUrls.length > 0) {
        fields.media = { itemsInfo: { items: c.photoUrls.slice(0, 15).map((url) => ({ url })) } };
      }
      if (c.priceMinor !== undefined && variants.some((v) => v.id === variantId)) {
        const price = toMajor(c.priceMinor);
        Object.assign(
          fields,
          this.wholeVariants(p, (v) => (v.id === variantId ? price : undefined)),
        );
      }
      return Object.keys(fields).length > 0 ? fields : null;
    });
  }

  /** The product, its one variant and its stock in a single call. */
  async create(n: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const res = await this.post(
      "/stores/v3/products-with-inventory",
      {
        product: {
          name: wixName(n.title),
          productType: "PHYSICAL",
          physicalProperties: {},
          plainDescription: textToHtml(n.description).slice(0, 16000),
          visible: true,
          ...(n.brand ? { brand: { name: n.brand.slice(0, 50) } } : {}),
          ...(n.photoUrls.length > 0
            ? { media: { itemsInfo: { items: n.photoUrls.slice(0, 15).map((url) => ({ url })) } } }
            : {}),
          variantsInfo: {
            variants: [
              {
                sku: n.sku.slice(0, 40),
                ...(n.barcode ? { barcode: n.barcode.slice(0, 40) } : {}),
                visible: true,
                price: { actualPrice: { amount: toMajor(n.priceMinor) } },
                inventoryItem: { quantity: Math.max(0, Math.trunc(n.quantity)) },
                physicalProperties: {},
              },
            ],
          },
        },
        returnEntity: true,
      },
      "new listing",
    );
    if (res.kind !== "ok") {
      if (res.kind === "terminal" && /sku_already_exist/.test(res.code)) {
        return {
          ...res,
          messageForSeller: `Your Wix store already has a product with the SKU ${n.sku}. Give this product a different SKU, or import the Wix one.`,
        };
      }
      if (res.kind === "terminal" && /barcode_already_exist/.test(res.code)) {
        return { ...res, messageForSeller: "Your Wix store already has a product with this barcode." };
      }
      return res;
    }
    const body = res.value as {
      product?: { id?: unknown; variantsInfo?: { variants?: { id?: unknown }[] } };
      inventoryResults?: { error?: unknown; results?: { itemMetadata?: { success?: boolean } }[] };
    };
    const id = body?.product?.id;
    const variantId = body?.product?.variantsInfo?.variants?.[0]?.id;
    if (typeof id !== "string" || typeof variantId !== "string") return shape("new product");
    // A 200 does not prove the stock was created. A product Wix is not counting would sell without
    // limit, so if the stock did not land it is set now, and failing that the product is taken down.
    const inv = body.inventoryResults;
    const stocked =
      !inv?.error && (inv?.results ?? []).length > 0 && inv?.results?.every((r) => r.itemMetadata?.success !== false);
    if (!stocked) {
      const fixed = await this.setStock(id, variantId, n.quantity);
      if (fixed.kind !== "ok") {
        await sendJson(
          this.cfg,
          this.token,
          "DELETE",
          `/stores/v3/products/${encodeURIComponent(id)}`,
          undefined,
          "clean-up",
        );
        return fixed.kind === "terminal"
          ? {
              kind: "retryable",
              message: `Wix did not accept the stock for the new product: ${fixed.messageForSeller}`,
            }
          : fixed;
      }
    }
    return {
      kind: "ok",
      value: {
        externalListingId: listingId(id, variantId),
        externalIds: { productId: id, variantId, catalog: "v3", sku: n.sku },
      },
    };
  }

  /** Off sale: stock to zero, and a product with a single variant is hidden from the site as well. */
  async remove(productId: string, variantId: string): Promise<PushResult> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    if (!p.value) return { kind: "ok", value: undefined };
    const zero = await this.setStock(productId, variantId, 0);
    if (zero.kind !== "ok") return zero;
    if ((p.value.variantsInfo?.variants ?? []).length > 1) return zero;
    return this.patch(productId, (now) => (now.visible === false ? null : { visible: false }));
  }

  async details(productId: string, variantId: string): Promise<PushResult<Details>> {
    const p = await this.product(productId, ["PLAIN_DESCRIPTION", "MEDIA_ITEMS_INFO"]);
    if (p.kind !== "ok") return p;
    if (!p.value) return { kind: "ok", value: { photoUrls: [] } };
    const description = p.value.plainDescription ? htmlToText(p.value.plainDescription) : "";
    const barcode = p.value.variantsInfo?.variants?.find((v) => v.id === variantId)?.barcode;
    return {
      kind: "ok",
      value: {
        ...(description ? { description } : {}),
        photoUrls: photos(p.value),
        ...(p.value.brand?.name ? { brand: p.value.brand.name } : {}),
        ...(barcode ? { barcode } : {}),
      },
    };
  }
}
