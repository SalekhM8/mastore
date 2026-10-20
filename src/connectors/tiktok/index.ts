import { z } from "zod";
import type { Requirement, SharedDetails } from "@/domain/catalogue/requirements";
import type {
  ChannelCapabilities,
  CredentialBundle,
  HealthReport,
  NormalisedInbound,
  Page,
  PushResult,
  RemoteListing,
  RemoteListingRef,
  WorkspaceId,
} from "@/domain/channels/types";
import type {
  AccountContext,
  CategoryOption,
  ChannelConnector,
  ListingRef,
  ListingSnapshotValue,
  RawWebhookRequest,
  ReadinessItem,
  WebhookVerification,
} from "../contract";
import * as auth from "./auth";
import type { TikTokConfig } from "./config";
import * as orders from "./orders";
import * as products from "./products";
import * as returnsApi from "./returns";
import * as taxonomy from "./taxonomy";
import { parseBody, parseInbound, verify } from "./webhooks";

export type { TikTokConfig } from "./config";
export { sign as signWebhook } from "./webhooks";

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(50),
  title: z.string().min(1).max(255),
  description: z.string().min(1).max(500_000),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().min(0),
  condition: z.string().optional(),
  photoUrls: z.array(z.string().url()).min(1).max(9),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});

const ListingChangesSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  description: z.string().min(1).max(500_000).optional(),
  priceMinor: z.number().int().positive().optional(),
  photoUrls: z.array(z.string().url()).max(9).optional(),
  condition: z.string().optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

const NO_SHOP: PushResult = {
  kind: "auth_revoked",
  message: "This TikTok Shop account has no shop cipher on record. Reconnect it from the Channels page.",
};

/** TikTok requires parcel dimensions on every product. Shown to the seller and editable per product. */
export const DEFAULT_SIZE_CM = "30 x 20 x 5";
export interface SizeCm {
  readonly length: number;
  readonly width: number;
  readonly height: number;
}

/** "30 x 20 x 5", "30x20x5" or "30, 20, 5" → centimetres. Null unless three positive numbers. */
export function parseSizeCm(raw: string): SizeCm | null {
  const n = (raw.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
  if (n.length !== 3 || n.some((x) => !(x > 0) || x > 300)) return null;
  return { length: n[0] as number, width: n[1] as number, height: n[2] as number };
}

function shopOf(account: AccountContext): products.Shop | null {
  const cipher = account.credentials.extra?.shopCipher;
  return cipher ? { token: account.credentials.accessToken, cipher } : null;
}

interface Target {
  readonly productId: string;
  readonly skuId?: string;
  readonly warehouseId?: string;
}

function targetOf(listing: ListingRef): Target {
  return {
    productId: listing.externalIds.productId ?? listing.externalListingId,
    ...(listing.externalIds.skuId ? { skuId: listing.externalIds.skuId } : {}),
    ...(listing.externalIds.warehouseId ? { warehouseId: listing.externalIds.warehouseId } : {}),
  };
}

/**
 * TikTok Shop (UK). One shop per connected account, keyed by shop id, with the shop cipher kept
 * in the credential bundle. Products need a category id and go through TikTok's audit after every
 * submission; orders arrive by webhook with a per-order fetch, and by poll. See README.md here.
 */
export class TikTokConnector implements ChannelConnector {
  readonly channel = "tiktok" as const;

  constructor(private readonly cfg: TikTokConfig) {}

  async suggestCategories(account: AccountContext, product: SharedDetails): Promise<PushResult<CategoryOption[]>> {
    const shop = shopOf(account);
    if (!shop) return { kind: "auth_revoked", message: "This TikTok Shop account has no shop on record." };
    const rec = await taxonomy.recommend(this.cfg, shop, product.title, product.description);
    // TikTok recommends one leaf at most, and nothing for a vague title: add matches from the words.
    // The title says what the item is; the description is only a fallback (it often says "test", "gift"...).
    let words = await taxonomy.suggestFromWords(this.cfg, shop, product.title, product.condition);
    if (words.kind === "ok" && words.value.length === 0 && product.description) {
      words = await taxonomy.suggestFromWords(this.cfg, shop, product.description, product.condition);
    }
    if (rec.kind !== "ok" && words.kind !== "ok") return rec;
    const fromWords = words.kind === "ok" ? words.value : [];
    const recommended = rec.kind === "ok" ? rec.value.filter((r) => !fromWords.some((w) => w.id === r.id)) : [];
    // TikTok's pick leads only when it shares a word with the title; otherwise it goes after the word matches.
    const productWords = new Set(
      product.title
        .toLowerCase()
        .match(/[a-z0-9]{3,}/g)
        ?.map((w) => w.replace(/s$/, "")) ?? [],
    );
    const relevant = (c: { name: string }) =>
      (c.name.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).some((w) => productWords.has(w.replace(/s$/, "")));
    // TikTok's own pick is trusted when it shares a word with the title; word matches carry their own
    // confidence; anything else is a suggestion the seller confirms.
    const ordered = [
      ...recommended.filter(relevant).map((c) => ({ ...c, confident: true })),
      ...fromWords,
      ...recommended.filter((c) => !relevant(c)).map((c) => ({ ...c, confident: false })),
    ];
    const firstConfident = ordered.findIndex((c) => c.confident);
    // Only the first suggestion can be pre-selected; it is confident only if nothing above it was doubtful.
    return {
      kind: "ok",
      value: ordered.slice(0, 8).map((c, i) => ({ ...c, confident: i === 0 && firstConfident === 0 })),
    };
  }

  async searchCategories(account: AccountContext, query: string): Promise<PushResult<CategoryOption[]>> {
    const shop = shopOf(account);
    if (!shop) return { kind: "auth_revoked", message: "This TikTok Shop account has no shop on record." };
    return taxonomy.search(this.cfg, shop, query);
  }

  async categoryRequirements(account: AccountContext, categoryId: string): Promise<PushResult<Requirement[]>> {
    const shop = shopOf(account);
    if (!shop) return { kind: "auth_revoked", message: "This TikTok Shop account has no shop on record." };
    const r = await taxonomy.attributes(this.cfg, shop, categoryId);
    return r.kind === "ok" ? { kind: "ok", value: taxonomy.toRequirements(r.value) } : r;
  }

  /**
   * TikTok requires a parcel weight on every product. The shop default fills it, else 0.5 kg, the
   * default the shop settings page shows; the seller sees it and can change it per product.
   */
  listingQuestions(account: AccountContext): Requirement[] {
    const d = (account.settings.defaults ?? {}) as Record<string, string | undefined>;
    return [
      {
        name: "tiktok_weight_kg",
        label: "Parcel weight (kg)",
        required: true,
        defaultValue: d.tiktok_weight_kg || "0.5",
      },
      {
        name: "tiktok_size_cm",
        label: "Parcel size (cm, L x W x H)",
        required: true,
        defaultValue: d.tiktok_size_cm || DEFAULT_SIZE_CM,
      },
    ];
  }

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: true, createListings: true, priceUpdates: true, auth: "oauth" };
  }

  buildAuthorizeUrl(input: { workspaceId: WorkspaceId; state: string; redirectUri: string }): URL {
    return auth.buildAuthorizeUrl(this.cfg, input);
  }

  exchangeAuthCode(input: { code: string; redirectUri: string }): Promise<PushResult<CredentialBundle>> {
    return auth.exchangeAuthCode(this.cfg, input.code);
  }

  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    return auth.refreshCredentials(this.cfg, bundle);
  }

  /** The shop chosen at connect time. Webhooks carry `shop_id`, so it keys the account. */
  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const shopId = bundle.extra?.shopId;
    if (!shopId) {
      return {
        kind: "terminal",
        code: "tiktok.identity.no_shop",
        messageForSeller: "TikTok Shop did not say which shop this is. Connect again from the Channels page.",
      };
    }
    return {
      kind: "ok",
      value: {
        externalAccountId: shopId,
        displayName: bundle.extra?.shopName ?? shopId,
        marketplace: `TIKTOK_${bundle.extra?.shopRegion || "GB"}`,
      },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const res = await auth.getShops(this.cfg, account.credentials.accessToken);
    if (res.kind !== "ok") return { ok: false, checkedAt, detail: res.kind === "retryable" ? res.message : res.kind };
    const present = res.value.some((s) => s.shopId === account.externalAccountId);
    return present ? { ok: true, checkedAt } : { ok: false, checkedAt, detail: "shop no longer authorised" };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    const shop = shopOf(account);
    if (!shop) return Promise.resolve(NO_SHOP as PushResult<never>);
    return products.searchProducts(this.cfg, shop, cursor);
  }

  /** TikTok sends stock from a warehouse (the shop's pickup address); a shop without one cannot list. */
  async shopReadiness(account: AccountContext): Promise<PushResult<readonly ReadinessItem[]>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const w = await products.defaultWarehouse(this.cfg, shop);
    if (w.kind !== "ok" && !(w.kind === "terminal" && w.code === "tiktok.no_warehouse")) return w as PushResult<never>;
    return {
      kind: "ok",
      value: [
        {
          key: "warehouse",
          label: "Warehouse",
          ok: w.kind === "ok",
          message:
            "A warehouse: the address TikTok collects from. In TikTok Seller Center: My Account, Account settings, Warehouse, add your pickup address.",
          action: { label: "Open TikTok Seller Center", url: "https://seller-uk.tiktok.com/" },
        },
      ],
    };
  }

  /**
   * One product TikTok just announced (a product event for an id Mastore has not seen): the seller
   * made it in Seller Center, so it arrives in Mastore within seconds rather than at the hourly sweep.
   */
  async getRemoteListing(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const r = await products.getProduct(this.cfg, shop, externalListingId);
    if (r.kind !== "ok") return r;
    return { kind: "ok", value: products.snapshotToRemote(r.value) };
  }

  /** Description, photos, brand and barcode, to complete a product that came in from TikTok. */
  async getListingDetails(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ description?: string; photoUrls: readonly string[]; brand?: string; barcode?: string }>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const r = await products.getProduct(this.cfg, shop, targetOf(listing).productId);
    if (r.kind !== "ok") return r;
    return { kind: "ok", value: { ...r.value.details, photoUrls: r.value.photoUrls } };
  }

  private async resolve(shop: products.Shop, listing: ListingRef): Promise<PushResult<Required<Target>>> {
    const t = targetOf(listing);
    let skuId = t.skuId;
    let warehouseId = t.warehouseId;
    if (!skuId || !warehouseId) {
      const snap = await products.getProduct(this.cfg, shop, t.productId);
      if (snap.kind !== "ok") return snap;
      skuId = skuId ?? snap.value.skuId;
      warehouseId = warehouseId ?? snap.value.warehouseId;
    }
    if (!warehouseId) {
      const wh = await products.defaultWarehouse(this.cfg, shop);
      if (wh.kind !== "ok") return wh;
      warehouseId = wh.value;
    }
    if (!skuId) {
      return {
        kind: "terminal",
        code: "tiktok.no_sku",
        messageForSeller: "This TikTok Shop product has no SKU to update.",
      };
    }
    return { kind: "ok", value: { productId: t.productId, skuId, warehouseId } };
  }

  /** Quantity on the SKU's warehouse stock. Stock returning to a deactivated product reactivates it. */
  async pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP;
    const t = await this.resolve(shop, listing);
    if (t.kind !== "ok") return t;
    const set = await products.updateInventory(
      this.cfg,
      shop,
      t.value.productId,
      t.value.skuId,
      t.value.warehouseId,
      quantity,
    );
    if (set.kind !== "ok" || quantity <= 0) return set;
    const snap = await products.getProduct(this.cfg, shop, t.value.productId);
    if (snap.kind === "ok" && snap.value.status === "SELLER_DEACTIVATED") {
      return products.activate(this.cfg, shop, t.value.productId);
    }
    return set;
  }

  async pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP;
    const t = await this.resolve(shop, listing);
    if (t.kind !== "ok") return t;
    return products.updatePrice(this.cfg, shop, t.value.productId, t.value.skuId, priceMinor);
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "tiktok.draft.shape",
        messageForSeller: `The listing is missing something TikTok Shop needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.tiktok ?? {}) };
    const categoryId = (hints.tiktokCategoryId ?? hints.tiktok_category_id ?? hints.categoryId ?? "").trim();
    if (!/^\d+$/.test(categoryId)) {
      return {
        kind: "terminal",
        code: "tiktok.needs_category",
        messageForSeller:
          "TikTok Shop needs a category for this product. Add the TikTok category id on the product, then publish again.",
      };
    }
    const weightKg = Number(hints.tiktokWeightKg ?? hints.tiktok_weight_kg ?? "0.5");
    const size = parseSizeCm(hints.tiktok_size_cm ?? DEFAULT_SIZE_CM);
    if (!size) {
      return {
        kind: "terminal",
        code: "tiktok.size",
        messageForSeller: "Parcel size must be three numbers in cm, for example 30 x 20 x 5.",
      };
    }

    const warehouse = await products.defaultWarehouse(this.cfg, shop);
    if (warehouse.kind !== "ok") return warehouse;
    const imageUris: string[] = [];
    for (const url of d.photoUrls) {
      const up = await products.uploadImage(this.cfg, shop, url);
      if (up.kind !== "ok") return up;
      imageUris.push(up.value);
    }
    // Attributes the planner chose arrive as "attr:<name>"; TikTok wants ids, so map against the category.
    const chosen: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.channelHints?.tiktok ?? {}))
      if (k.startsWith("attr:")) chosen[k.slice(5)] = v;
    let productAttributes: ReturnType<typeof taxonomy.productAttributes> = [];
    if (Object.keys(chosen).length) {
      const attrs = await taxonomy.attributes(this.cfg, shop, categoryId);
      if (attrs.kind === "ok") productAttributes = taxonomy.productAttributes(attrs.value, chosen);
    }
    const created = await products.createProduct(this.cfg, shop, {
      productAttributes,
      sku: d.sku,
      title: d.title,
      description: d.description,
      priceMinor: d.priceMinor,
      quantity: d.quantity,
      categoryId,
      ...((hints.tiktokBrandId ?? hints.tiktok_brand_id)
        ? { brandId: hints.tiktokBrandId ?? hints.tiktok_brand_id }
        : {}),
      imageUris,
      warehouseId: warehouse.value,
      preOwned: d.condition !== undefined && d.condition !== "new",
      weightKg: Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 0.5,
      sizeCm: size,
    });
    if (created.kind !== "ok") return created;
    return {
      kind: "ok",
      value: {
        externalListingId: created.value.productId,
        externalIds: {
          productId: created.value.productId,
          skuId: created.value.skuId,
          warehouseId: warehouse.value,
          sellerSku: d.sku,
        },
        // TikTok reviews every new product before buyers see it; the review check reads back its decision.
        processing: true,
      },
    };
  }

  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP;
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "tiktok.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const c = parsed.data;
    const t = targetOf(listing);
    if (c.priceMinor !== undefined) {
      const priced = await this.pushPrice(account, listing, c.priceMinor);
      if (priced.kind !== "ok") return priced;
    }
    const imageUris: string[] = [];
    for (const url of c.photoUrls ?? []) {
      const up = await products.uploadImage(this.cfg, shop, url);
      if (up.kind !== "ok") return up;
      imageUris.push(up.value);
    }
    return products.partialEdit(this.cfg, shop, t.productId, {
      ...(c.title ? { title: c.title } : {}),
      ...(c.description ? { description: c.description } : {}),
      ...(imageUris.length > 0 ? { imageUris } : {}),
    });
  }

  async snapshotListing(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const r = await products.getProduct(this.cfg, shop, targetOf(listing).productId);
    if (r.kind === "terminal" && r.code === "tiktok.not_found") {
      return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    }
    if (r.kind !== "ok") return r;
    const ended = ["DELETED", "PLATFORM_DEACTIVATED", "SELLER_DEACTIVATED", "FREEZE"].includes(r.value.status);
    return {
      kind: "ok",
      value: {
        available: r.value.available,
        priceMinor: r.value.priceMinor,
        title: r.value.title,
        status: ended ? "ended" : "active",
        ...(ended ? {} : { review: products.reviewOf(r.value) }),
      },
    };
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const shop = shopOf(account);
    if (!shop) return Promise.resolve(NO_SHOP);
    return products.deactivate(this.cfg, shop, targetOf(listing).productId);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    return verify(this.cfg, request);
  }

  parseBody(raw: string): unknown {
    return parseBody(raw);
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    return parseInbound(payload, topic);
  }

  /**
   * One order, plus any buyer return on it: TikTok's return webhook names the order, so the return
   * reaches the Returns inbox in seconds. If the returns lookup fails the order still goes through;
   * the order poll's returns pass picks the return up later.
   */
  async pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const order = await orders.getOrder(this.cfg, shop, orderId);
    if (order.kind !== "ok") return order;
    const returns = await returnsApi.searchReturns(this.cfg, shop, { orderIds: [orderId] });
    return { kind: "ok", value: returns.kind === "ok" ? [...order.value, ...returns.value] : order.value };
  }

  pullReturns(account: AccountContext, sinceIso: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const shop = shopOf(account);
    if (!shop) return Promise.resolve(NO_SHOP as PushResult<never>);
    return returnsApi.searchReturns(this.cfg, shop, { sinceIso });
  }

  pullOrders(account: AccountContext, sinceIso: string, cursor?: string): Promise<PushResult<Page<NormalisedInbound>>> {
    const shop = shopOf(account);
    if (!shop) return Promise.resolve(NO_SHOP as PushResult<never>);
    return orders.searchOrders(this.cfg, shop, sinceIso, cursor);
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const shop = shopOf(account);
    if (!shop) return NO_SHOP as PushResult<never>;
    const out = new Map<string, number>();
    for (const ref of refs) {
      const r = await products.getProduct(this.cfg, shop, targetOf(ref).productId);
      if (r.kind === "terminal" && r.code === "tiktok.not_found") {
        out.set(ref.externalListingId, 0);
        continue;
      }
      if (r.kind !== "ok") return r;
      out.set(ref.externalListingId, r.value.available);
    }
    return { kind: "ok", value: out };
  }
}
