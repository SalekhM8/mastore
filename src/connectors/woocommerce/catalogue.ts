import { z } from "zod";
import { htmlToText } from "@/domain/catalogue/text";
import type { PushResult, RemoteListing, RemoteListingRef } from "@/domain/channels/types";
import type { ListingSnapshotValue } from "../contract";
import { listingId, type WooConfig } from "./config";
import { api, type Creds, nowOf, toMajor, toMinor, totalPages } from "./http";

/**
 * Products and variations through REST API v3. A listing is a simple product (variation 0) or one
 * variation of a variable product. Grouped and external products hold no stock and are skipped.
 *
 * WooCommerce counts stock only where "Manage stock" is on. A product not managed sells as long as
 * it is marked in stock, so it imports as 1 (or 0 when out of stock) and the first stock update from
 * Mastore turns managing on. A variation can leave its stock to its product ("parent"): it imports
 * with its product's count, and the first update gives it a count of its own, because Mastore keeps
 * one count per listing.
 */

const Id = z.union([z.number(), z.string()]).transform((v) => String(v));
const ManageStock = z.union([z.boolean(), z.literal("parent")]).nullish();
const Image = z.object({ src: z.string().nullish() }).passthrough();

const Product = z
  .object({
    id: Id,
    name: z.string().nullish(),
    type: z.string().nullish(),
    status: z.string().nullish(),
    sku: z.string().nullish(),
    price: z.union([z.string(), z.number()]).nullish(),
    regular_price: z.union([z.string(), z.number()]).nullish(),
    description: z.string().nullish(),
    short_description: z.string().nullish(),
    manage_stock: ManageStock,
    stock_quantity: z.coerce.number().nullish(),
    stock_status: z.string().nullish(),
    images: z.array(Image).nullish(),
    global_unique_id: z.string().nullish(),
    date_created_gmt: z.string().nullish(),
  })
  .passthrough();
type ProductT = z.infer<typeof Product>;

const Variation = z
  .object({
    id: Id,
    status: z.string().nullish(),
    sku: z.string().nullish(),
    price: z.union([z.string(), z.number()]).nullish(),
    manage_stock: ManageStock,
    stock_quantity: z.coerce.number().nullish(),
    stock_status: z.string().nullish(),
    image: Image.nullish(),
    attributes: z.array(z.object({ option: z.string().nullish() }).passthrough()).nullish(),
    global_unique_id: z.string().nullish(),
  })
  .passthrough();
type VariationT = z.infer<typeof Variation>;

export interface NewProduct {
  readonly sku: string;
  readonly title: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly photoUrls: readonly string[];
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
  readonly barcode?: string;
}

const STOCKED_TYPES = new Set(["simple", "variable"]);

/** Plain text to the simple HTML WordPress shows. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** WordPress titles carry HTML entities ("Tom &amp; Jerry"). */
function decode(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#8211;/g, "–")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** What a product or variation shows for sale. `parent` is the product's own count, for "parent" stock. */
export function stockOf(
  item: { manage_stock?: boolean | "parent" | null; stock_quantity?: number | null; stock_status?: string | null },
  parent?: { manage_stock?: boolean | "parent" | null; stock_quantity?: number | null },
): number {
  if (item.manage_stock === true && typeof item.stock_quantity === "number")
    return Math.max(0, Math.trunc(item.stock_quantity));
  if (item.manage_stock === "parent" && parent?.manage_stock === true && typeof parent.stock_quantity === "number") {
    return Math.max(0, Math.trunc(parent.stock_quantity));
  }
  return item.stock_status === "outofstock" ? 0 : 1;
}

/** Whether WooCommerce keeps a count for it at all ("Manage stock" on, here or on the parent product). */
export function tracked(
  item: { manage_stock?: boolean | "parent" | null },
  parent?: { manage_stock?: boolean | "parent" | null },
): boolean {
  return item.manage_stock === true || (item.manage_stock === "parent" && parent?.manage_stock === true);
}

/**
 * In `quantities`: a listing WooCommerce keeps no count for. Its "1" is not a count, so the drift check
 * must not read it as one (it would undo every sale of it as a seller's edit back to 1).
 */
export const UNTRACKED = -1;

function statusOf(s: string | null | undefined): RemoteListing["status"] {
  if (s === "publish" || s === null || s === undefined) return "active";
  if (s === "trash") return "ended";
  return "draft";
}

function remoteOf(p: ProductT, v?: VariationT): RemoteListing {
  const name = decode(p.name ?? "");
  const options = (v?.attributes ?? []).map((a) => (a.option ?? "").trim()).filter(Boolean);
  const sku = (v ? v.sku : p.sku)?.trim();
  const photos = [v?.image?.src, ...(p.images ?? []).map((i) => i.src)].filter(
    (u, i, all): u is string => typeof u === "string" && u.length > 0 && all.indexOf(u) === i,
  );
  const productStatus = statusOf(p.status);
  const status =
    v && productStatus === "active" ? statusOf(v.status === "private" ? "draft" : v.status) : productStatus;
  return {
    externalListingId: listingId(p.id, v?.id ?? 0),
    externalIds: { productId: p.id, variationId: v?.id ?? "0", ...(sku ? { sku } : {}) },
    title: options.length > 0 ? `${name} - ${options.join(" / ")}` : name,
    ...(sku ? { sku } : {}),
    quantity: v ? stockOf(v, p) : stockOf(p),
    price: { amountMinor: toMinor(v ? v.price : p.price), currency: "GBP" },
    status,
    photoUrls: photos,
  };
}

const NOT_FOUND: PushResult<never> = {
  kind: "terminal",
  code: "woocommerce.not_found",
  messageForSeller: "WooCommerce could not find this product. It may have been deleted on your store.",
};

export class Catalogue {
  constructor(
    private readonly cfg: WooConfig,
    private readonly creds: Creds,
  ) {}

  private call(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    context: string,
    opts: { query?: Record<string, string>; body?: unknown; timeoutMs?: number } = {},
  ) {
    return api(this.cfg, this.creds, method, path, context, opts);
  }

  private async product(productId: string): Promise<PushResult<ProductT | null>> {
    const res = await this.call("GET", `/products/${encodeURIComponent(productId)}`, "product lookup");
    if (res.kind === "terminal" && res.code === "woocommerce.not_found") return { kind: "ok", value: null };
    if (res.kind !== "ok") return res;
    const p = Product.safeParse(res.value.json);
    return p.success ? { kind: "ok", value: p.data } : { kind: "ok", value: null };
  }

  private async variations(productId: string): Promise<PushResult<VariationT[]>> {
    const out: VariationT[] = [];
    for (let page = 1; page <= 20; page++) {
      const res = await this.call("GET", `/products/${encodeURIComponent(productId)}/variations`, "variation list", {
        query: { per_page: "100", page: String(page) },
      });
      if (res.kind !== "ok") return res;
      for (const raw of Array.isArray(res.value.json) ? res.value.json : []) {
        const v = Variation.safeParse(raw);
        if (v.success) out.push(v.data);
      }
      if (page >= totalPages(res.value.headers)) break;
    }
    return { kind: "ok", value: out };
  }

  private async listingsOf(p: ProductT): Promise<PushResult<RemoteListing[]>> {
    if (!STOCKED_TYPES.has(p.type ?? "simple")) return { kind: "ok", value: [] };
    if (p.type !== "variable") return { kind: "ok", value: [remoteOf(p)] };
    const vs = await this.variations(p.id);
    if (vs.kind !== "ok") return vs;
    return { kind: "ok", value: vs.value.map((v) => remoteOf(p, v)) };
  }

  /** One page of fifty products, with the variations of each variable product. The cursor is the next page. */
  async listPage(cursor?: string): Promise<PushResult<{ items: RemoteListing[]; nextCursor?: string }>> {
    const page = Math.max(1, Number(cursor ?? "1") || 1);
    const res = await this.call("GET", "/products", "product list", {
      query: { per_page: "50", page: String(page), orderby: "id", order: "asc", status: "any" },
    });
    if (res.kind !== "ok") return res;
    const items: RemoteListing[] = [];
    for (const raw of Array.isArray(res.value.json) ? res.value.json : []) {
      const p = Product.safeParse(raw);
      if (!p.success) continue;
      const l = await this.listingsOf(p.data);
      if (l.kind !== "ok") return l;
      items.push(...l.value);
    }
    const more = page < totalPages(res.value.headers);
    return { kind: "ok", value: more ? { items, nextCursor: String(page + 1) } : { items } };
  }

  async getListings(productId: string): Promise<PushResult<RemoteListing[]>> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    return p.value ? this.listingsOf(p.value) : { kind: "ok", value: [] };
  }

  async snapshot(productId: string, variationId: string): Promise<PushResult<ListingSnapshotValue>> {
    const all = await this.getListings(productId);
    if (all.kind !== "ok") return all;
    const hit = all.value.find((l) => l.externalListingId === listingId(productId, variationId));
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

  /** Live stock for many listings: products a hundred at a time, then each variable product's variations. */
  async quantities(
    ids: readonly { productId: string; variationId: string }[],
  ): Promise<PushResult<Map<string, number>>> {
    const out = new Map<string, number>();
    const products = [...new Set(ids.map((i) => i.productId))];
    const byId = new Map<string, ProductT>();
    for (let i = 0; i < products.length; i += 100) {
      const chunk = products.slice(i, i + 100);
      const res = await this.call("GET", "/products", "stock lookup", {
        query: { include: chunk.join(","), per_page: "100", status: "any" },
      });
      if (res.kind !== "ok") return res;
      for (const raw of Array.isArray(res.value.json) ? res.value.json : []) {
        const p = Product.safeParse(raw);
        if (p.success) byId.set(p.data.id, p.data);
      }
    }
    for (const [pid, p] of byId) {
      if (p.type !== "variable") {
        out.set(listingId(pid, 0), tracked(p) ? stockOf(p) : UNTRACKED);
        continue;
      }
      if (!ids.some((i) => i.productId === pid && i.variationId !== "0")) continue;
      const vs = await this.variations(pid);
      if (vs.kind !== "ok") return vs;
      for (const v of vs.value) out.set(listingId(pid, v.id), tracked(v, p) ? stockOf(v, p) : UNTRACKED);
    }
    for (const i of ids) {
      const key = listingId(i.productId, i.variationId);
      if (!out.has(key)) out.set(key, 0);
    }
    return { kind: "ok", value: out };
  }

  private path(productId: string, variationId: string): string {
    const p = `/products/${encodeURIComponent(productId)}`;
    return variationId && variationId !== "0" ? `${p}/variations/${encodeURIComponent(variationId)}` : p;
  }

  /**
   * Sets the count, turning "Manage stock" on. WooCommerce has no "only if it is still N" write, so a
   * sale landing at the same moment can be overwritten for a moment; the sale's order then reaches
   * Mastore and the corrected count follows.
   */
  async setStock(productId: string, variationId: string, quantity: number): Promise<PushResult> {
    const want = Math.max(0, Math.trunc(quantity));
    const res = await this.call("PUT", this.path(productId, variationId), "stock update", {
      body: { manage_stock: true, stock_quantity: want },
    });
    if (res.kind !== "ok") return res;
    const after = Variation.safeParse(res.value.json);
    // A plugin that manages stock itself (a multi-warehouse or ERP plugin) may keep its own figure.
    if (
      after.success &&
      after.data.manage_stock === true &&
      after.data.stock_quantity !== want &&
      after.data.stock_quantity !== null
    ) {
      return {
        kind: "terminal",
        code: "woocommerce.stock_kept",
        messageForSeller: `Your WooCommerce store kept its own stock count (${after.data.stock_quantity}) instead of Mastore's (${want}). A stock plugin on your site may be managing it.`,
      };
    }
    return { kind: "ok", value: undefined };
  }

  /** The regular price. A sale price set in WooCommerce stays as it is. */
  async setPrice(productId: string, variationId: string, priceMinor: number): Promise<PushResult> {
    const res = await this.call("PUT", this.path(productId, variationId), "price update", {
      body: { regular_price: toMajor(priceMinor) },
    });
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  /** Name and description are the product's, so they change only for a simple product. */
  async update(productId: string, variationId: string, c: Changes): Promise<PushResult> {
    const body: Record<string, unknown> = {};
    if (variationId === "0") {
      if (c.title !== undefined) body.name = c.title.trim();
      if (c.description !== undefined) body.description = textToHtml(c.description);
    }
    if (c.priceMinor !== undefined) body.regular_price = toMajor(c.priceMinor);
    if (Object.keys(body).length === 0) return { kind: "ok", value: undefined };
    const res = await this.call("PUT", this.path(productId, variationId), "listing update", { body });
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  /**
   * A published simple product with managed stock. WooCommerce fetches the photos itself while it
   * answers, which can take a while on small hosting, so this call waits longer. If the answer is
   * lost, the retry finds the product by SKU: one made moments ago with the same name is Mastore's.
   */
  async create(n: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const found = await this.call("GET", "/products", "SKU check", { query: { sku: n.sku, status: "any" } });
    if (found.kind !== "ok") return found;
    for (const raw of Array.isArray(found.value.json) ? found.value.json : []) {
      const p = Product.safeParse(raw);
      if (!p.success || p.data.sku !== n.sku) continue;
      if (n.previousListingId === listingId(p.data.id, 0)) return this.revive(p.data.id, n);
      const made = Date.parse(`${p.data.date_created_gmt ?? ""}Z`);
      const recent = Number.isFinite(made) && nowOf(this.cfg).getTime() - made < 15 * 60_000;
      if (recent && decode(p.data.name ?? "") === n.title.trim()) {
        return {
          kind: "ok",
          value: {
            externalListingId: listingId(p.data.id, 0),
            externalIds: { productId: p.data.id, variationId: "0", sku: n.sku },
          },
        };
      }
      return {
        kind: "terminal",
        code: "woocommerce.sku_exists",
        messageForSeller: `Your WooCommerce store already has a product with the SKU ${n.sku}. Give this product a different SKU, or import the WooCommerce one.`,
      };
    }
    const res = await this.call("POST", "/products", "new listing", {
      timeoutMs: 60_000,
      body: {
        name: n.title.trim(),
        type: "simple",
        status: "publish",
        sku: n.sku,
        regular_price: toMajor(n.priceMinor),
        description: textToHtml(n.description),
        manage_stock: true,
        stock_quantity: Math.max(0, Math.trunc(n.quantity)),
        ...(n.barcode ? { global_unique_id: n.barcode } : {}),
        ...(n.photoUrls.length > 0 ? { images: n.photoUrls.slice(0, 10).map((src) => ({ src })) } : {}),
      },
    });
    if (res.kind !== "ok") {
      if (res.kind === "terminal" && /invalid_sku|duplicate/.test(res.code)) {
        return {
          ...res,
          messageForSeller: `Your WooCommerce store already has a product with the SKU ${n.sku}. Give this product a different SKU, or import the WooCommerce one.`,
        };
      }
      return res;
    }
    const p = Product.safeParse(res.value.json);
    if (!p.success) {
      return {
        kind: "terminal",
        code: "woocommerce.shape",
        messageForSeller: "WooCommerce returned an unexpected new product.",
      };
    }
    return {
      kind: "ok",
      value: {
        externalListingId: listingId(p.data.id, 0),
        externalIds: { productId: p.data.id, variationId: "0", sku: n.sku },
      },
    };
  }

  /**
   * The simple product Mastore ended here earlier (draft, stock 0), published again: back to published
   * with the seller's current name, description, price and stock.
   */
  private async revive(productId: string, n: NewProduct): Promise<PushResult<RemoteListingRef>> {
    const res = await this.call("PUT", this.path(productId, "0"), "listing relist", {
      body: {
        status: "publish",
        name: n.title.trim(),
        description: textToHtml(n.description),
        regular_price: toMajor(n.priceMinor),
        manage_stock: true,
        stock_quantity: Math.max(0, Math.trunc(n.quantity)),
      },
    });
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalListingId: listingId(productId, 0), externalIds: { productId, variationId: "0", sku: n.sku } },
    };
  }

  /** Off sale: stock to zero, and a simple product is moved back to draft (not deleted). */
  async remove(productId: string, variationId: string): Promise<PushResult> {
    const zero = await this.setStock(productId, variationId, 0);
    if (zero.kind === "terminal" && zero.code === "woocommerce.not_found") return { kind: "ok", value: undefined };
    if (zero.kind !== "ok" || variationId !== "0") return zero;
    const res = await this.call("PUT", this.path(productId, "0"), "listing removal", { body: { status: "draft" } });
    return res.kind === "ok" ? { kind: "ok", value: undefined } : res;
  }

  async details(productId: string, variationId: string): Promise<PushResult<Details>> {
    const p = await this.product(productId);
    if (p.kind !== "ok") return p;
    if (!p.value) return NOT_FOUND;
    const html = p.value.description || p.value.short_description || "";
    const description = html ? htmlToText(html) : "";
    let barcode = p.value.global_unique_id?.trim();
    if (variationId !== "0") {
      const v = await this.call("GET", this.path(productId, variationId), "variation lookup");
      if (v.kind === "ok") {
        const parsed = Variation.safeParse(v.value.json);
        if (parsed.success && parsed.data.global_unique_id?.trim()) barcode = parsed.data.global_unique_id.trim();
      }
    }
    return {
      kind: "ok",
      value: {
        ...(description ? { description } : {}),
        photoUrls: (p.value.images ?? [])
          .map((i) => i.src)
          .filter((u): u is string => typeof u === "string" && u.length > 0),
        ...(barcode ? { barcode } : {}),
      },
    };
  }
}
