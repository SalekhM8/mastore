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
  RawWebhookRequest,
  WebhookVerification,
} from "../contract";
import * as auth from "./auth";
import { type EbayConfig, UK_MARKETPLACE_ID } from "./config";
import * as fulfillment from "./fulfillment";
import { apiUrl, exchange, restHeaders } from "./http";
import * as inventory from "./inventory";
import {
  isPlatformNotification,
  NotificationVerifier,
  parseInbound,
  parsePlatformNotification,
  verifyPlatformNotification,
} from "./notifications";
import * as returnsApi from "./returns";
import * as taxonomy from "./taxonomy";
import * as trading from "./trading";

export type { EbayConfig } from "./config";
export { orderIdFromNotification } from "./notifications";

interface Cursor {
  readonly model: "inventory" | "trading";
  readonly offset: number;
}

function decodeCursor(cursor?: string): Cursor {
  if (!cursor) return { model: "inventory", offset: 0 };
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<Cursor>;
    return {
      model: parsed.model === "trading" ? "trading" : "inventory",
      offset: typeof parsed.offset === "number" ? parsed.offset : 0,
    };
  } catch {
    return { model: "inventory", offset: 0 };
  }
}

function encodeCursor(c: Cursor): string {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

/** Which API manages this listing. Listings without an offer id are Trading API listings. */
function modelOf(listing: ListingRef): "inventory" | "trading" {
  if (listing.listingModel) return listing.listingModel;
  return listing.externalIds.offerId ? "inventory" : "trading";
}

function inventoryTarget(listing: ListingRef): inventory.InventoryTarget | null {
  const offerId = listing.externalIds.offerId;
  const sku = listing.externalIds.sku;
  return offerId && sku ? { offerId, sku } : null;
}

function tradingTarget(listing: ListingRef): trading.TradingTarget {
  const variationSku = listing.externalIds.variationSku;
  return { itemId: listing.externalListingId, ...(variationSku ? { variationSku } : {}) };
}

const MISSING_OFFER: PushResult = {
  kind: "terminal",
  code: "ebay.missing_offer",
  messageForSeller: "This eBay listing has no offer id on record. Re-import the listing from eBay.",
};

/**
 * eBay (UK). Two listing models live side by side: Inventory API (offers) and Trading API
 * (website-created listings). Every outbound call picks the API from the listing's model.
 * See README.md in this folder.
 */
const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(50),
  title: z.string().min(1).max(80),
  description: z.string().min(1).max(500_000),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().positive(),
  condition: z.enum([
    "new",
    "new_other",
    "refurbished",
    "used_like_new",
    "used_very_good",
    "used_good",
    "used_acceptable",
    "for_parts",
  ]),
  photoUrls: z.array(z.string().url()).max(24),
  brand: z.string().max(65).optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});

const ListingChangesSchema = z.object({
  title: z.string().min(1).max(80).optional(),
  description: z.string().min(1).max(500_000).optional(),
  priceMinor: z.number().int().positive().optional(),
  condition: z
    .enum([
      "new",
      "new_other",
      "refurbished",
      "used_like_new",
      "used_very_good",
      "used_good",
      "used_acceptable",
      "for_parts",
    ])
    .optional(),
  photoUrls: z.array(z.string().url()).max(24).optional(),
  brand: z.string().max(65).optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

export class EbayConnector implements ChannelConnector {
  readonly channel = "ebay" as const;
  private readonly verifier: NotificationVerifier;

  constructor(private readonly cfg: EbayConfig) {
    this.verifier = new NotificationVerifier(cfg);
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

  /** The seller behind a token. `username` becomes external_account_id; webhooks route by it. */
  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const res = await auth.getSellerIdentity(this.cfg, bundle);
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalAccountId: res.value.username, displayName: res.value.username, marketplace: UK_MARKETPLACE_ID },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const res = await exchange(this.cfg, apiUrl(this.cfg, "/sell/account/v1/privilege"), {
      method: "GET",
      headers: restHeaders(account.credentials.accessToken),
    });
    if (res.kind !== "ok") return { ok: false, checkedAt, detail: res.kind === "retryable" ? res.message : res.kind };
    const ok = res.value.status >= 200 && res.value.status < 300;
    return ok ? { ok, checkedAt } : { ok, checkedAt, detail: `eBay returned ${res.value.status}` };
  }

  async listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    const token = account.credentials.accessToken;
    const c = decodeCursor(cursor);
    if (c.model === "inventory") {
      const page = await inventory.listInventory(this.cfg, token, c.offset);
      if (page.kind !== "ok") return page;
      const next = page.value.hasMore
        ? encodeCursor({ model: "inventory", offset: c.offset + page.value.items.length })
        : encodeCursor({ model: "trading", offset: 1 });
      return { kind: "ok", value: { items: page.value.items, nextCursor: next } };
    }
    const page = await trading.listActive(this.cfg, token, Math.max(1, c.offset));
    if (page.kind !== "ok") return page;
    return {
      kind: "ok",
      value: {
        items: page.value.items,
        ...(page.value.hasMore ? { nextCursor: encodeCursor({ model: "trading", offset: c.offset + 1 }) } : {}),
      },
    };
  }

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const token = account.credentials.accessToken;
    if (modelOf(listing) === "trading")
      return trading.reviseQuantity(this.cfg, token, tradingTarget(listing), quantity);
    const target = inventoryTarget(listing);
    return target ? inventory.updateQuantity(this.cfg, token, target, quantity) : Promise.resolve(MISSING_OFFER);
  }

  async pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const token = account.credentials.accessToken;
    if (modelOf(listing) === "trading") {
      const r = await trading.revisePrice(this.cfg, token, tradingTarget(listing), priceMinor);
      return this.retryBelowBestOffer(r, token, listing, priceMinor);
    }
    const target = inventoryTarget(listing);
    return target ? inventory.updatePrice(this.cfg, token, target, priceMinor) : Promise.resolve(MISSING_OFFER);
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "ebay.draft.shape",
        messageForSeller:
          "The listing is missing something eBay needs: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "),
      };
    }
    const d = parsed.data;
    // Item specifics come only from "aspect:<Name>" hints, which the listing planner fills for this
    // category. Other product attributes (barcodes, other channels' fields) never become specifics.
    const ebayHints = d.channelHints?.ebay ?? {};
    const aspects: Record<string, string> = {};
    const hints: Record<string, string> = {};
    for (const [k, v] of Object.entries(ebayHints)) {
      if (k.startsWith("aspect:")) aspects[k.slice(7)] = v;
      else hints[k] = v;
    }
    // Shop defaults (postage, returns, dispatch, postcode) set once per account; per-listing hints win.
    const defaults = (account.settings.defaults ?? {}) as Record<string, unknown>;
    for (const k of [
      "shippingService",
      "shippingCostMinor",
      "dispatchDays",
      "returnsAccepted",
      "returnsWithin",
      "returnsPaidBy",
      "postalCode",
    ]) {
      const v = defaults[`ebay_${k}`];
      if (typeof v === "string" && v && hints[k] === undefined) hints[k] = v;
    }
    const hasBrandAspect = Object.keys(aspects).some((k) => k.toLowerCase() === "brand");
    const res = await trading.addFixedPriceItem(this.cfg, account.credentials.accessToken, {
      sku: d.sku,
      title: d.title,
      description: d.description,
      priceMinor: d.priceMinor,
      quantity: d.quantity,
      condition: d.condition,
      photoUrls: d.photoUrls,
      ...(d.brand && !hasBrandAspect ? { brand: d.brand } : {}),
      attributes: aspects,
      hints,
    });
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalListingId: res.value.itemId, externalIds: { listingModel: "trading", sku: d.sku } },
    };
  }

  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "ebay.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const c = parsed.data;
    const token = account.credentials.accessToken;
    if (modelOf(listing) === "trading") {
      const r = await trading.reviseFixedPriceItem(this.cfg, token, listing.externalListingId, c);
      if (c.priceMinor === undefined || r.kind !== "terminal" || r.code !== "ebay.best_offer_threshold") return r;
      // Price conflicted with Best Offer: lower the thresholds with the price, then send the other fields.
      const priced = await this.retryBelowBestOffer(r, token, listing, c.priceMinor);
      if (priced.kind !== "ok") return priced;
      const { priceMinor: _price, ...rest } = c;
      return trading.reviseFixedPriceItem(this.cfg, token, listing.externalListingId, rest);
    }
    const target = inventoryTarget(listing);
    if (!target) return MISSING_OFFER;
    if (c.priceMinor !== undefined) {
      const priced = await inventory.updatePrice(this.cfg, token, target, c.priceMinor);
      if (priced.kind !== "ok") return priced;
    }
    const { priceMinor: _ignored, ...productChanges } = c;
    if (Object.keys(productChanges).length === 0) return { kind: "ok", value: undefined };
    return inventory.updateInventoryItem(this.cfg, token, target.sku, productChanges);
  }

  /** Current quantity, price, title and status straight from eBay, for one listing. */
  async snapshotListing(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ available: number; priceMinor: number; title: string; status: "active" | "ended" }>> {
    const token = account.credentials.accessToken;
    if (modelOf(listing) === "trading") {
      const r = await trading.getItemSnapshot(this.cfg, token, listing.externalListingId);
      if (r.kind !== "ok") return r;
      return {
        kind: "ok",
        value: {
          available: r.value.available,
          priceMinor: r.value.priceMinor,
          title: r.value.title,
          status: r.value.status === "Active" ? "active" : "ended",
        },
      };
    }
    const target = inventoryTarget(listing);
    if (!target) return MISSING_OFFER as PushResult<never>;
    const quantities = await this.pullListingQuantities(account, [listing]);
    if (quantities.kind !== "ok") return quantities;
    return {
      kind: "ok",
      value: {
        available: quantities.value.get(listing.externalListingId) ?? 0,
        priceMinor: 0,
        title: "",
        status: "active",
      },
    };
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const token = account.credentials.accessToken;
    if (modelOf(listing) === "trading") return trading.endItem(this.cfg, token, listing.externalListingId);
    const offerId = listing.externalIds.offerId;
    return offerId ? inventory.withdrawOffer(this.cfg, token, offerId) : Promise.resolve(MISSING_OFFER);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    if (isPlatformNotification(request.rawBody)) {
      if (!this.cfg.devId) return { valid: false, externalEventId: "platform:unverifiable", topic: "platform:unknown" };
      return verifyPlatformNotification(request.rawBody, {
        devId: this.cfg.devId,
        appId: this.cfg.clientId,
        certId: this.cfg.clientSecret,
      });
    }
    return this.verifier.verify(request);
  }

  /** Turn on eBay's per-seller sale and listing notifications for this account. Idempotent. */
  subscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    if (!this.cfg.webhookEndpointUrl)
      return Promise.resolve({
        kind: "terminal",
        code: "ebay.no_endpoint",
        messageForSeller: "Notifications are not configured.",
      });
    // An Auth'n'Auth token, when the seller has granted one, is what eBay will actually deliver against.
    const legacy = account.credentials.extra?.authNAuthToken;
    return trading.setNotificationPreferences(
      this.cfg,
      legacy ? { authNAuthToken: legacy } : account.credentials.accessToken,
      this.cfg.webhookEndpointUrl,
      this.cfg.alertEmail,
    );
  }

  pullReturns(account: AccountContext, sinceIso: string): Promise<PushResult<NormalisedInbound[]>> {
    return returnsApi.pullReturns(this.cfg, account.credentials.accessToken, sinceIso);
  }

  async suggestCategories(_account: AccountContext, product: SharedDetails): Promise<PushResult<CategoryOption[]>> {
    return taxonomy.suggest(this.cfg, [product.title, product.brand].filter(Boolean).join(" "));
  }

  async searchCategories(_account: AccountContext, query: string): Promise<PushResult<CategoryOption[]>> {
    return taxonomy.suggest(this.cfg, query);
  }

  async categoryRequirements(_account: AccountContext, categoryId: string): Promise<PushResult<Requirement[]>> {
    return taxonomy.requirements(this.cfg, categoryId);
  }

  getRemoteListing(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>> {
    return trading.getItemAsRemote(this.cfg, account.credentials.accessToken, externalListingId);
  }

  async getListingDetails(account: AccountContext, listing: ListingRef) {
    if (modelOf(listing) !== "trading") {
      return {
        kind: "terminal" as const,
        code: "ebay.details.inventory_model",
        messageForSeller: "Details for Inventory API listings are read from the inventory item.",
      };
    }
    return trading.getItemDetails(this.cfg, account.credentials.accessToken, listing.externalListingId);
  }

  /** A price cut blocked by Best Offer amounts: the seller asked for the price, so lower the amounts with it. */
  private async retryBelowBestOffer(
    first: PushResult,
    token: string,
    listing: ListingRef,
    priceMinor: number,
  ): Promise<PushResult> {
    if (first.kind !== "terminal" || first.code !== "ebay.best_offer_threshold") return first;
    const r = await trading.revisePriceLoweringBestOffer(this.cfg, token, listing.externalListingId, priceMinor);
    return r.kind === "ok" ? { kind: "ok", value: undefined } : r;
  }

  /** Instant updates, step 1: a sign-in session and the eBay page where the seller approves it. */
  async startNotificationConsent(): Promise<PushResult<{ sessionId: string; url: URL }>> {
    const s = await trading.getSessionId(this.cfg);
    if (s.kind !== "ok") return s;
    return { kind: "ok", value: { sessionId: s.value, url: trading.legacySignInUrl(this.cfg, s.value) } };
  }

  /** Instant updates, step 2: the token for that session and the eBay user it belongs to. */
  async finishNotificationConsent(
    sessionId: string,
  ): Promise<PushResult<{ token: string; expiresAt: string | null; userId: string }>> {
    const t = await trading.fetchToken(this.cfg, sessionId);
    if (t.kind !== "ok") return t;
    const u = await trading.getUserId(this.cfg, t.value.token);
    if (u.kind !== "ok") return u;
    return { kind: "ok", value: { ...t.value, userId: u.value } };
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    if (topic.startsWith("platform:") && typeof payload === "string") return parsePlatformNotification(payload, topic);
    return parseInbound(payload, topic);
  }

  /** When ORDER_CONFIRMATION carries no line items, the job calls this with the order id. */
  pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    return fulfillment.getOrder(this.cfg, account.credentials.accessToken, orderId);
  }

  /** Trading GetOrders rather than the Fulfillment API: it includes unpaid orders, which already hold stock on eBay. */
  pullOrders(account: AccountContext, sinceIso: string, cursor?: string): Promise<PushResult<Page<NormalisedInbound>>> {
    return trading.getOrders(this.cfg, account.credentials.accessToken, sinceIso, cursor);
  }

  async pullListingQuantities(
    account: AccountContext,
    listings: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const token = account.credentials.accessToken;
    const out = new Map<string, number>();
    // Many trading listings: read them in bulk from the active list (100 per call) instead of one GetItem each.
    const tradingIds = new Set(listings.filter((l) => modelOf(l) !== "inventory").map((l) => l.externalListingId));
    const bulk = new Map<string, number>();
    if (tradingIds.size > 3) {
      for (let page = 1; page <= 50; page++) {
        const res = await trading.listActive(this.cfg, token, page);
        if (res.kind !== "ok") return res;
        for (const item of res.value.items) bulk.set(item.externalListingId, item.quantity);
        if (!res.value.hasMore) break;
      }
    }
    for (const listing of listings) {
      const fromBulk = bulk.get(listing.externalListingId);
      if (fromBulk !== undefined) {
        out.set(listing.externalListingId, fromBulk);
        continue;
      }
      if (modelOf(listing) === "inventory") {
        const offerId = listing.externalIds.offerId;
        if (!offerId) continue;
        const offer = await inventory.getOffer(this.cfg, token, offerId);
        if (offer.kind === "terminal" && offer.code === "ebay.listing_not_found") {
          out.set(listing.externalListingId, 0);
          continue;
        }
        if (offer.kind !== "ok") return offer;
        out.set(listing.externalListingId, offer.value.availableQuantity ?? 0);
      } else {
        const item = await trading.getItemQuantity(this.cfg, token, listing.externalListingId);
        if (item.kind === "terminal" && item.code === "ebay.listing_not_found") {
          out.set(listing.externalListingId, 0);
          continue;
        }
        if (item.kind !== "ok") return item;
        out.set(listing.externalListingId, item.value.available);
      }
    }
    return { kind: "ok", value: out };
  }
}
