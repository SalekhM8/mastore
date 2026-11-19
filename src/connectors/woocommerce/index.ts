import { z } from "zod";
import type {
  ChannelCapabilities,
  CredentialBundle,
  HealthReport,
  NormalisedInbound,
  Page,
  PushResult,
  RemoteListing,
  RemoteListingRef,
} from "@/domain/channels/types";
import type {
  AccountContext,
  ChannelConnector,
  ListingRef,
  ListingSnapshotValue,
  RawWebhookRequest,
  WebhookVerification,
} from "../contract";
import { authorizeUrl, settle } from "./auth";
import { Catalogue, UNTRACKED } from "./catalogue";
import { listingId, MARKETPLACE, normaliseStore, splitListingId, storeKey, type WooConfig } from "./config";
import { api, type Creds, nowOf } from "./http";
import * as orders from "./orders";
import * as hooks from "./webhooks";

export { bundleFromKeys, KeysPayload } from "./auth";
export type { WooConfig } from "./config";
export { resetStoreCache } from "./http";

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(100),
  title: z.string().min(1),
  description: z.string().optional(),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().min(0),
  condition: z.string().optional(),
  photoUrls: z.array(z.string().url()).optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  previousListingId: z.string().optional(),
});

const ListingChangesSchema = z.object({
  priceMinor: z.number().int().positive().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  photoUrls: z.array(z.string().url()).optional(),
  condition: z.string().optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

const NO_KEY: PushResult<never> = {
  kind: "auth_revoked",
  message: "Mastore has no key for this WooCommerce store. Reconnect it from the Marketplaces page.",
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function credsOf(bundle: CredentialBundle): Creds | null {
  const store = bundle.extra?.store;
  const secret = bundle.extra?.consumerSecret;
  return store && secret ? { store, key: bundle.accessToken, secret } : null;
}

function idsOf(listing: ListingRef): { productId: string; variationId: string } {
  const productId = listing.externalIds.productId;
  const variationId = listing.externalIds.variationId;
  return productId && variationId ? { productId, variationId } : splitListingId(listing.externalListingId);
}

/**
 * WooCommerce (a seller's own WordPress shop). The seller approves Mastore on their site and it sends
 * Mastore a REST API key pair; from then on Mastore uses REST API v3 with that pair over HTTPS.
 * Orders arrive as signed webhooks Mastore creates on the store, with a poll as the backstop. A
 * Mastore listing here is one simple product or one variation. See README.md.
 */
export class WooCommerceConnector implements ChannelConnector {
  readonly channel = "woocommerce" as const;

  constructor(private readonly cfg: WooConfig) {}

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: true, createListings: true, priceUpdates: true, auth: "oauth" };
  }

  shopAddress(raw: string): string | null {
    return normaliseStore(raw);
  }

  buildAuthorizeUrl(input: { state: string; redirectUri: string; shop?: string }): URL | null {
    const store = input.shop ? normaliseStore(input.shop) : null;
    return store ? authorizeUrl(this.cfg, { store, state: input.state, redirectUri: input.redirectUri }) : null;
  }

  /**
   * WooCommerce has no code to exchange: the key pair reaches Mastore by its own request to the keys
   * address and is handed to `refreshCredentials` to be checked. Nothing arrives here.
   */
  async exchangeAuthCode(): Promise<PushResult<CredentialBundle>> {
    return {
      kind: "terminal",
      code: "woocommerce.no_code",
      messageForSeller: "WooCommerce did not send Mastore a key. Start again from the Marketplaces page.",
    };
  }

  /** A key pair does not expire. Used once at connect to check it and settle the store's address. */
  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    return settle(this.cfg, bundle);
  }

  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const creds = credsOf(bundle);
    if (!creds) return NO_KEY;
    const res = await api(this.cfg, creds, "GET", "/settings/general/woocommerce_currency", "store check");
    if (res.kind !== "ok") return res;
    const currency = String(asRecord(res.value.json)?.value ?? "").toUpperCase();
    // Mastore keeps every price in pounds; a store selling in another currency would be mispriced.
    if (currency !== "GBP") {
      return {
        kind: "terminal",
        code: "woocommerce.currency",
        messageForSeller: `Mastore works in pounds, and this WooCommerce store sells in ${currency || "another currency"}. Only a store that sells in GBP can be connected.`,
      };
    }
    const key = storeKey(creds.store);
    const name = bundle.extra?.name?.trim() || new URL(creds.store).hostname;
    return { kind: "ok", value: { externalAccountId: key, displayName: name, marketplace: MARKETPLACE } };
  }

  private catalogue(account: AccountContext): PushResult<Catalogue> {
    const creds = credsOf(account.credentials);
    return creds ? { kind: "ok", value: new Catalogue(this.cfg, creds) } : NO_KEY;
  }

  private async withCatalogue<T>(
    account: AccountContext,
    run: (c: Catalogue) => Promise<PushResult<T>>,
  ): Promise<PushResult<T>> {
    const c = this.catalogue(account);
    return c.kind === "ok" ? run(c.value) : c;
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = nowOf(this.cfg).toISOString();
    const creds = credsOf(account.credentials);
    if (!creds) return { ok: false, checkedAt, detail: "no key on record" };
    const res = await api(this.cfg, creds, "GET", "/settings/general/woocommerce_currency", "health check");
    if (res.kind === "ok") return { ok: true, checkedAt };
    return {
      ok: false,
      checkedAt,
      detail: res.kind === "terminal" ? res.messageForSeller : res.kind === "rate_limited" ? res.kind : res.message,
    };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    return this.withCatalogue(account, (c) => c.listPage(cursor));
  }

  async getRemoteListing(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>> {
    const { productId } = splitListingId(externalListingId);
    const r = await this.withCatalogue(account, (c) => c.getListings(productId));
    if (r.kind !== "ok") return r;
    const hit = r.value.find((l) => l.externalListingId === externalListingId);
    return hit
      ? { kind: "ok", value: hit }
      : {
          kind: "terminal",
          code: "woocommerce.not_found",
          messageForSeller: "WooCommerce could not find this product. It may have been deleted on your store.",
        };
  }

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const { productId, variationId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.setStock(productId, variationId, quantity));
  }

  pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const { productId, variationId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.setPrice(productId, variationId, priceMinor));
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "woocommerce.draft.shape",
        messageForSeller: `The listing is missing something WooCommerce needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.woocommerce ?? {}) };
    const barcode = (hints.barcode ?? "").replace(/[\s-]/g, "");
    return this.withCatalogue(account, (c) =>
      c.create({
        sku: d.sku,
        title: d.title,
        description: d.description ?? "",
        priceMinor: d.priceMinor,
        quantity: d.quantity,
        photoUrls: d.photoUrls ?? [],
        ...(barcode ? { barcode } : {}),
        ...(d.previousListingId ? { previousListingId: d.previousListingId } : {}),
      }),
    );
  }

  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "woocommerce.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const { productId, variationId } = idsOf(listing);
    const c = parsed.data;
    return this.withCatalogue(account, (cat) =>
      cat.update(productId, variationId, {
        ...(c.title !== undefined ? { title: c.title } : {}),
        ...(c.description !== undefined ? { description: c.description } : {}),
        ...(c.priceMinor !== undefined ? { priceMinor: c.priceMinor } : {}),
      }),
    );
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const { productId, variationId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.remove(productId, variationId));
  }

  snapshotListing(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>> {
    const { productId, variationId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.snapshot(productId, variationId));
  }

  getListingDetails(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ description?: string; photoUrls: readonly string[]; brand?: string; barcode?: string }>> {
    const { productId, variationId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.details(productId, variationId));
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const ids = refs.map(idsOf);
    const r = await this.withCatalogue(account, (c) => c.quantities(ids));
    if (r.kind !== "ok") return r;
    const out = new Map<string, number>();
    refs.forEach((ref, i) => {
      const id = ids[i];
      if (!id) return;
      const q = r.value.get(listingId(id.productId, id.variationId)) ?? 0;
      // Left out when WooCommerce keeps no count: there is nothing to compare with Mastore's.
      if (q !== UNTRACKED) out.set(ref.externalListingId, q);
    });
    return { kind: "ok", value: out };
  }

  subscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    const creds = credsOf(account.credentials);
    return creds ? hooks.subscribe(this.cfg, creds) : Promise.resolve(NO_KEY);
  }

  unsubscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    const creds = credsOf(account.credentials);
    return creds ? hooks.unsubscribe(this.cfg, creds) : Promise.resolve(NO_KEY);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    const topic = hooks.topicOf(request.headers) || "UNREADABLE";
    const externalEventId = hooks.eventIdOf(request.headers) ?? "woocommerce:unreadable";
    if (!hooks.signatureValid(this.cfg, request.headers, request.rawBody))
      return { valid: false, externalEventId, topic };
    const store = hooks.sourceOf(request.headers);
    // No order id is named: the body is the whole order, so there is never anything to fetch.
    return { valid: true, externalEventId, topic, ...(store ? { externalAccountId: store } : {}) };
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    const body = asRecord(payload);
    if (!body) return [];
    const now = nowOf(this.cfg);
    // The whole order. One that took no stock (pending, failed, refunded) gives nothing.
    if (topic === "order.created" || topic === "order.updated") return orders.orderToInbound(body, now);
    // A product was edited. Title, price and status are followed; stock is not, because WooCommerce
    // raises this event for a sale's own stock change too, and the sale is counted from the order.
    if (topic === "product.updated") {
      const id = body.id;
      if (typeof id !== "number" && typeof id !== "string") return [];
      const occurredAt = now.toISOString();
      const parent = body.parent_id;
      // A variation's own event names its product as the parent.
      if ((typeof parent === "number" || typeof parent === "string") && Number(parent) > 0) {
        return [{ type: "listing_changed", externalListingId: listingId(parent, id), occurredAt, detailsOnly: true }];
      }
      const variations = Array.isArray(body.variations) ? (body.variations as unknown[]) : [];
      if (body.type === "variable") {
        return variations
          .filter((v): v is number | string => typeof v === "number" || typeof v === "string")
          .map((v) => ({
            type: "listing_changed" as const,
            externalListingId: listingId(id, v),
            occurredAt,
            detailsOnly: true,
          }));
      }
      return [{ type: "listing_changed", externalListingId: listingId(id, 0), occurredAt, detailsOnly: true }];
    }
    return [];
  }

  async pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const creds = credsOf(account.credentials);
    return creds ? orders.getOrder(this.cfg, creds, orderId) : NO_KEY;
  }

  async pullOrders(
    account: AccountContext,
    sinceIso: string,
    cursor?: string,
  ): Promise<PushResult<Page<NormalisedInbound>>> {
    const creds = credsOf(account.credentials);
    return creds ? orders.pullOrders(this.cfg, creds, sinceIso, cursor) : NO_KEY;
  }
}
