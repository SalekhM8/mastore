import { z } from "zod";
import type { SharedDetails } from "@/domain/catalogue/requirements";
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
  WebhookVerification,
} from "../contract";
import * as auth from "./auth";
import * as catalog from "./catalog";
import { type AmazonConfig, UK_MARKETPLACE_ID } from "./config";
import * as listings from "./listings";
import { parseOrderChange, subscribeSeller, verifyForwarded } from "./notifications";
import * as orders from "./orders";
import * as reports from "./reports";

export type { AmazonConfig } from "./config";
export { signBody } from "./notifications";

const CONDITIONS = [
  "new",
  "new_other",
  "refurbished",
  "used_like_new",
  "used_very_good",
  "used_good",
  "used_acceptable",
  "for_parts",
] as const;

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(40),
  title: z.string().min(1).max(500),
  description: z.string().max(500_000).optional(),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().min(0),
  condition: z.enum(CONDITIONS),
  photoUrls: z.array(z.string().url()).optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});

const ListingChangesSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(500_000).optional(),
  priceMinor: z.number().int().positive().optional(),
  condition: z.enum(CONDITIONS).optional(),
  photoUrls: z.array(z.string().url()).optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

const NO_SELLER: PushResult = {
  kind: "auth_revoked",
  message: "This Amazon account has no seller id on record. Reconnect it from the Channels page.",
};

function sellerIdOf(account: AccountContext): string | null {
  return account.credentials.extra?.sellerId ?? account.externalAccountId ?? null;
}

/** Amazon listings are keyed by seller SKU; the product type is needed on every patch. */
function target(listing: ListingRef): { sku: string; productType: string } {
  return {
    sku: listing.externalIds.sku ?? listing.externalListingId,
    productType: listing.externalIds.productType ?? "PRODUCT",
  };
}

/**
 * Amazon (amazon.co.uk). Offers attach to catalogue items, so publishing needs an ASIN: either
 * given by the seller (channelHints.amazon.asin), or found from the product barcode. Notifications
 * arrive through an AWS forwarder; the order poll is the safety net. See README.md in this folder.
 */
export class AmazonConnector implements ChannelConnector {
  readonly channel = "amazon" as const;

  constructor(private readonly cfg: AmazonConfig) {}

  /**
   * On Amazon the "category" is the catalogue product the offer attaches to (its ASIN). Barcode
   * first, which is exact; otherwise a keyword search on the title for the seller to confirm.
   */
  async suggestCategories(account: AccountContext, product: SharedDetails): Promise<PushResult<CategoryOption[]>> {
    const r = await catalog.searchCatalog(this.cfg, account.credentials.accessToken, {
      ...(product.barcode ? { barcode: product.barcode } : {}),
      keywords: [product.brand, product.title].filter(Boolean).join(" "),
    });
    if (r.kind !== "ok") return r;
    return { kind: "ok", value: r.value.map((m) => ({ id: m.asin, name: `${m.title ?? m.asin} (${m.asin})` })) };
  }

  async searchCategories(account: AccountContext, query: string): Promise<PushResult<CategoryOption[]>> {
    const q = query.trim();
    const asin = /^[A-Z0-9]{10}$/.test(q.toUpperCase()) && !/^\d{10}$/.test(q) ? q.toUpperCase() : null;
    const r = asin
      ? await catalog
          .findCatalogItem(this.cfg, account.credentials.accessToken, asin, "ASIN")
          .then((x) => (x.kind === "ok" ? { kind: "ok" as const, value: x.value ? [x.value] : [] } : x))
      : await catalog.searchCatalog(
          this.cfg,
          account.credentials.accessToken,
          /^\d{8,14}$/.test(q) ? { barcode: q } : { keywords: q },
        );
    if (r.kind !== "ok") return r;
    return { kind: "ok", value: r.value.map((m) => ({ id: m.asin, name: `${m.title ?? m.asin} (${m.asin})` })) };
  }

  requestReturnsReport(account: AccountContext, sinceIso: string): Promise<PushResult<{ reportId: string }>> {
    return reports.requestReturnsReport(this.cfg, account.credentials.accessToken, sinceIso);
  }

  collectReturnsReport(account: AccountContext, reportId: string): Promise<PushResult<reports.ReportState>> {
    return reports.collectReturnsReport(this.cfg, account.credentials.accessToken, reportId);
  }

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: true, createListings: true, priceUpdates: true, auth: "oauth" };
  }

  buildAuthorizeUrl(input: { workspaceId: WorkspaceId; state: string; redirectUri: string }): URL {
    return auth.buildAuthorizeUrl(this.cfg, input);
  }

  exchangeAuthCode(input: {
    code: string;
    redirectUri: string;
    params?: Readonly<Record<string, string>>;
  }): Promise<PushResult<CredentialBundle>> {
    const sellerId = input.params?.selling_partner_id;
    return auth.exchangeAuthCode(this.cfg, {
      code: input.code,
      redirectUri: input.redirectUri,
      ...(sellerId ? { sellerId } : {}),
    });
  }

  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    return auth.refreshCredentials(this.cfg, bundle);
  }

  /** The seller id (from the OAuth redirect) is the account key; the store name is what the seller sees. */
  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const res = await auth.getSellerIdentity(this.cfg, bundle);
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: {
        externalAccountId: res.value.sellerId,
        displayName: res.value.storeName,
        marketplace: res.value.marketplaceId,
      },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const sellerId = sellerIdOf(account);
    if (!sellerId) return { ok: false, checkedAt, detail: "no seller id" };
    const res = await auth.ukListingsProbe(this.cfg, account.credentials.accessToken, sellerId);
    if (res.kind === "ok") return { ok: true, checkedAt };
    return { ok: false, checkedAt, detail: res.kind === "terminal" ? res.messageForSeller : res.kind };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return Promise.resolve(NO_SELLER as PushResult<never>);
    return listings.searchListings(this.cfg, account.credentials.accessToken, sellerId, cursor);
  }

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return Promise.resolve(NO_SELLER);
    const t = target(listing);
    return listings.patchQuantity(this.cfg, account.credentials.accessToken, sellerId, t.sku, t.productType, quantity);
  }

  pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return Promise.resolve(NO_SELLER);
    const t = target(listing);
    return listings.patchPrice(this.cfg, account.credentials.accessToken, sellerId, t.sku, t.productType, priceMinor);
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return NO_SELLER as PushResult<never>;
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "amazon.draft.shape",
        messageForSeller:
          "The listing is missing something Amazon needs: " +
          parsed.error.issues.map((i) => i.path.join(".")).join(", "),
      };
    }
    const d = parsed.data;
    const token = account.credentials.accessToken;
    const hints = d.channelHints?.amazon ?? {};

    // 1. Which catalogue item? An ASIN from the seller wins; otherwise look the barcode up.
    let asin = hints.asin?.trim() || d.attributes?.asin?.trim() || "";
    let productType = hints.productType?.trim() || "";
    const barcode = (hints.barcode ?? d.attributes?.barcode ?? "").trim();
    if (asin && !productType) {
      const found = await catalog.findCatalogItem(this.cfg, token, asin, "ASIN");
      if (found.kind !== "ok") return found as PushResult<never>;
      if (!found.value) {
        return {
          kind: "terminal",
          code: "amazon.asin_not_found",
          messageForSeller: `Amazon has no catalogue item with ASIN ${asin} on amazon.co.uk. Check the ASIN on the product.`,
        };
      }
      productType = found.value.productType;
    } else if (!asin && barcode) {
      const type = catalog.identifierTypeFor(barcode);
      if (!type) {
        return {
          kind: "terminal",
          code: "amazon.barcode.shape",
          messageForSeller: `The barcode ${barcode} is not an EAN, UPC or ISBN, so Amazon cannot match it. Add the ASIN to the product instead.`,
        };
      }
      const found = await catalog.findCatalogItem(this.cfg, token, barcode, type);
      if (found.kind !== "ok") return found as PushResult<never>;
      if (!found.value) {
        return {
          kind: "terminal",
          code: "amazon.barcode_not_found",
          messageForSeller: `Amazon has no catalogue item for barcode ${barcode}. Add the ASIN to the product, or create the item in Seller Central first.`,
        };
      }
      asin = found.value.asin;
      productType = found.value.productType;
    }
    if (!asin) {
      return {
        kind: "terminal",
        code: "amazon.needs_asin",
        messageForSeller:
          "Amazon lists against an existing catalogue item. Add the product's barcode (EAN, UPC or ISBN) or its ASIN, then publish again.",
      };
    }

    // 2. The offer.
    const res = await listings.putOffer(this.cfg, token, sellerId, {
      sku: d.sku,
      asin,
      productType: productType || "PRODUCT",
      priceMinor: d.priceMinor,
      quantity: d.quantity,
      condition: listings.CONDITION_MAP[d.condition] ?? "used_good",
      ...(d.description && d.condition !== "new" ? { conditionNote: d.description } : {}),
    });
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: {
        externalListingId: d.sku,
        externalIds: { sku: d.sku, asin, productType: productType || "PRODUCT" },
        processing: true,
      },
    };
  }

  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return NO_SELLER;
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "amazon.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const c = parsed.data;
    const t = target(listing);
    return listings.patchOffer(this.cfg, account.credentials.accessToken, sellerId, t.sku, t.productType, {
      ...(c.priceMinor !== undefined ? { priceMinor: c.priceMinor } : {}),
      ...(c.condition ? { condition: listings.CONDITION_MAP[c.condition] ?? "used_good" } : {}),
      ...(c.description !== undefined && c.condition !== "new" ? { conditionNote: c.description } : {}),
      ...(c.title ? { title: c.title } : {}),
      ...(c.description ? { description: c.description } : {}),
      ...(c.photoUrls ? { photoUrls: c.photoUrls } : {}),
    });
  }

  async snapshotListing(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return NO_SELLER as PushResult<never>;
    const t = target(listing);
    const r = await listings.getListing(this.cfg, account.credentials.accessToken, sellerId, t.sku);
    if (r.kind === "terminal" && r.code === "amazon.not_found") {
      return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    }
    if (r.kind !== "ok") return r;
    return {
      kind: "ok",
      value: {
        available: r.value.available,
        priceMinor: r.value.priceMinor,
        title: r.value.title,
        status: "active",
        review: r.value.problem
          ? { state: "problem", message: r.value.problem, ...(r.value.action ? { action: r.value.action } : {}) }
          : // Live only once Amazon says buyers can buy it. Attached to the catalogue page is not enough:
            // Amazon builds the offer after that, and until then Seller Central shows "Missing offer".
            r.value.buyable
            ? { state: "live" }
            : { state: "processing" },
      },
    };
  }

  /** Order changes for this seller go to Mastore's queue, and from there straight to Mastore. */
  async subscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    if (!this.cfg.notificationDestinationId) return { kind: "ok", value: undefined };
    return subscribeSeller(this.cfg, account.credentials.accessToken, this.cfg.notificationDestinationId);
  }

  lookupBook(account: AccountContext, isbn: string) {
    return catalog.lookupBook(this.cfg, account.credentials.accessToken, isbn);
  }

  async listingRestriction(
    account: AccountContext,
    item: { categoryId: string; condition?: string },
  ): Promise<PushResult<{ message: string; action?: { label: string; url: string } } | null>> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return NO_SELLER as PushResult<never>;
    return listings.getRestriction(
      this.cfg,
      account.credentials.accessToken,
      sellerId,
      item.categoryId,
      listings.CONDITION_MAP[item.condition ?? ""] ?? "used_good",
    );
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return Promise.resolve(NO_SELLER);
    return listings.deleteListing(this.cfg, account.credentials.accessToken, sellerId, target(listing).sku);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    return verifyForwarded(this.cfg, request);
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    if (topic !== "ORDER_CHANGE") return [];
    return parseOrderChange(payload);
  }

  /** ORDER_CHANGE names the order but not its prices; the ingest job fetches the order here. */
  pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    return orders.getOrder(this.cfg, account.credentials.accessToken, orderId);
  }

  pullOrders(account: AccountContext, sinceIso: string, cursor?: string): Promise<PushResult<Page<NormalisedInbound>>> {
    return orders.pullOrders(this.cfg, account.credentials.accessToken, sinceIso, cursor);
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const sellerId = sellerIdOf(account);
    if (!sellerId) return NO_SELLER as PushResult<never>;
    const out = new Map<string, number>();
    for (const [i, ref] of refs.entries()) {
      // Amazon allows 5 listing reads a second per seller; this check runs every 5 minutes, so pace it.
      if (i > 0 && this.cfg.paceMs !== 0) await new Promise((res) => setTimeout(res, this.cfg.paceMs ?? 250));
      const r = await listings.getListing(this.cfg, account.credentials.accessToken, sellerId, target(ref).sku);
      if (r.kind === "terminal" && r.code === "amazon.not_found") {
        out.set(ref.externalListingId, 0);
        continue;
      }
      if (r.kind !== "ok") return r;
      // Settled only when Amazon shows buyers what it has been told. Until then Amazon is still applying
      // a change (it takes 5 to 15 minutes), and reading the old number as the seller's edit would undo
      // it everywhere: on 20 Oct a set-to-18 came back as 20 this way. Unsettled is left out.
      const { liveQuantity: live, submittedQuantity: told } = r.value;
      if (live === undefined) continue;
      if (told !== undefined && told !== live) continue;
      out.set(ref.externalListingId, live);
    }
    return { kind: "ok", value: out };
  }

  /** For tests and the connect flow. */
  static marketplace(): string {
    return UK_MARKETPLACE_ID;
  }
}
