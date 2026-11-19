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
import { authorizeUrl, exchangeCode, refresh, verifiedShop } from "./auth";
import { Catalogue, toRemote, UNTRACKED } from "./catalogue";
import { MARKETPLACE, normaliseShop, numericId, type ShopifyConfig, splitListingId } from "./config";
import { graphql, nowOf } from "./http";
import * as orders from "./orders";
import * as hooks from "./webhooks";

export type { ShopifyConfig } from "./config";

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(255),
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

/** What Mastore cannot work without. A write scope covers its read scope. */
const NEEDED_SCOPES = ["write_products", "write_inventory", "read_orders", "read_locations"];

const ORDER_TOPICS = new Set(["orders/create", "orders/cancelled"]);

const NOT_CONNECTED: PushResult<never> = {
  kind: "auth_revoked",
  message: "Mastore has no record of which Shopify store this is. Reconnect it from the Marketplaces page.",
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function idsOf(listing: ListingRef): { productId: string; variantId: string } {
  const productId = listing.externalIds.productId;
  const variantId = listing.externalIds.variantId;
  return productId && variantId ? { productId, variantId } : splitListingId(listing.externalListingId);
}

function granted(scopes: readonly string[], need: string): boolean {
  return scopes.includes(need) || (need.startsWith("read_") && scopes.includes(`write_${need.slice(5)}`));
}

/**
 * Shopify (a seller's own Shopify store). The seller installs Mastore's public app on their store
 * through the authorization code grant; Mastore then works through the GraphQL Admin API with an
 * expiring offline token, refreshed as it runs out. Orders arrive as signed webhooks, with a poll as
 * the backstop. A Mastore listing here is one variant of one Shopify product, stocked at one
 * location. See README.md.
 */
export class ShopifyConnector implements ChannelConnector {
  readonly channel = "shopify" as const;

  constructor(private readonly cfg: ShopifyConfig) {}

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: true, createListings: true, priceUpdates: true, auth: "oauth" };
  }

  shopAddress(raw: string): string | null {
    return normaliseShop(raw);
  }

  buildAuthorizeUrl(input: { state: string; redirectUri: string; shop?: string }): URL | null {
    const shop = input.shop ? normaliseShop(input.shop) : null;
    return shop ? authorizeUrl(this.cfg, { shop, state: input.state, redirectUri: input.redirectUri }) : null;
  }

  /**
   * The callback's whole query is checked against its HMAC, and the store named in it must be a
   * myshopify.com domain, before the code is exchanged. The location Mastore manages (the store's
   * primary one) is chosen here and kept with the credentials.
   */
  async exchangeAuthCode(input: {
    code: string;
    redirectUri: string;
    params?: Readonly<Record<string, string>>;
  }): Promise<PushResult<CredentialBundle>> {
    const shop = input.params ? verifiedShop(input.params, this.cfg.apiSecret) : null;
    if (!shop) {
      return {
        kind: "terminal",
        code: "shopify.install.unverified",
        messageForSeller: "Shopify did not confirm the sign-in. Start again from the Marketplaces page.",
      };
    }
    const bundle = await exchangeCode(this.cfg, shop, input.code);
    if (bundle.kind !== "ok") return bundle;
    const scopes = bundle.value.scopes;
    const missing = scopes.length > 0 ? NEEDED_SCOPES.filter((s) => !granted(scopes, s)) : [];
    if (missing.length > 0) {
      return {
        kind: "terminal",
        code: "shopify.install.scopes",
        messageForSeller:
          "Shopify connected without some of the permissions Mastore needs. Connect again and approve all of them.",
      };
    }
    const loc = await graphql<{ location?: { id?: string } | null }>(
      this.cfg,
      shop,
      bundle.value.accessToken,
      `query Primary { location { id } }`,
      {},
      "stock location",
    );
    if (loc.kind !== "ok") return loc;
    const locationId = numericId(loc.value.location?.id);
    if (!locationId) {
      return {
        kind: "terminal",
        code: "shopify.no_location",
        messageForSeller:
          "This Shopify store has no stock location. Add one in Shopify (Settings → Locations), then connect again.",
      };
    }
    return { kind: "ok", value: { ...bundle.value, extra: { ...(bundle.value.extra ?? {}), locationId } } };
  }

  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    return refresh(this.cfg, bundle);
  }

  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const shop = bundle.extra?.shop;
    if (!shop) return NOT_CONNECTED;
    const res = await graphql<{ shop?: { name?: string; currencyCode?: string } }>(
      this.cfg,
      shop,
      bundle.accessToken,
      `query Shop { shop { name currencyCode } }`,
      {},
      "store lookup",
    );
    if (res.kind !== "ok") return res;
    const currency = (res.value.shop?.currencyCode ?? "").toUpperCase();
    // Mastore keeps every price in pounds; a store selling in another currency would be mispriced.
    if (currency && currency !== "GBP") {
      return {
        kind: "terminal",
        code: "shopify.currency",
        messageForSeller: `Mastore works in pounds, and this Shopify store sells in ${currency}. Only a store that sells in GBP can be connected.`,
      };
    }
    const name = res.value.shop?.name?.trim() || shop.replace(/\.myshopify\.com$/, "");
    return { kind: "ok", value: { externalAccountId: shop, displayName: name, marketplace: MARKETPLACE } };
  }

  private shopOf(account: AccountContext): string | null {
    return account.credentials.extra?.shop ?? (normaliseShop(account.externalAccountId) || null);
  }

  private async catalogue(account: AccountContext): Promise<PushResult<Catalogue>> {
    const shop = this.shopOf(account);
    if (!shop) return NOT_CONNECTED;
    let locationId = account.credentials.extra?.locationId;
    if (!locationId) {
      const loc = await graphql<{ location?: { id?: string } | null }>(
        this.cfg,
        shop,
        account.credentials.accessToken,
        `query Primary { location { id } }`,
        {},
        "stock location",
      );
      if (loc.kind !== "ok") return loc;
      locationId = numericId(loc.value.location?.id);
      if (!locationId) return { kind: "retryable", message: "Shopify did not name the store's primary location" };
    }
    return { kind: "ok", value: new Catalogue(this.cfg, shop, account.credentials.accessToken, locationId) };
  }

  private async withCatalogue<T>(
    account: AccountContext,
    run: (c: Catalogue) => Promise<PushResult<T>>,
  ): Promise<PushResult<T>> {
    const c = await this.catalogue(account);
    return c.kind === "ok" ? run(c.value) : c;
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = nowOf(this.cfg).toISOString();
    const shop = this.shopOf(account);
    if (!shop) return { ok: false, checkedAt, detail: "no store on record" };
    const res = await graphql(
      this.cfg,
      shop,
      account.credentials.accessToken,
      `query Health { shop { id } }`,
      {},
      "health check",
    );
    if (res.kind === "ok") return { ok: true, checkedAt };
    return {
      ok: false,
      checkedAt,
      detail:
        res.kind === "retryable" || res.kind === "auth_revoked"
          ? res.message
          : res.kind === "terminal"
            ? res.messageForSeller
            : res.kind,
    };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    return this.withCatalogue(account, (c) => c.listPage(cursor));
  }

  getRemoteListing(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>> {
    const { variantId } = splitListingId(externalListingId);
    return this.withCatalogue(account, async (c) => {
      const v = await c.variant(variantId);
      if (v.kind !== "ok") return v;
      if (!v.value) {
        return {
          kind: "terminal",
          code: "shopify.not_found",
          messageForSeller: "Shopify could not find this product. It may have been deleted on Shopify.",
        };
      }
      return { kind: "ok", value: toRemote(v.value) };
    });
  }

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const { variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.setStock(variantId, quantity));
  }

  pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.setPrice(productId, variantId, priceMinor));
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "shopify.draft.shape",
        messageForSeller: `The listing is missing something Shopify needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.shopify ?? {}) };
    const barcode = (hints.barcode ?? "").replace(/[\s-]/g, "");
    return this.withCatalogue(account, (c) =>
      c.create({
        sku: d.sku,
        title: d.title,
        description: d.description ?? "",
        priceMinor: d.priceMinor,
        quantity: d.quantity,
        photoUrls: d.photoUrls ?? [],
        ...(d.brand ? { brand: d.brand } : {}),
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
        code: "shopify.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const { productId, variantId } = idsOf(listing);
    const c = parsed.data;
    return this.withCatalogue(account, (cat) =>
      cat.update(productId, variantId, {
        ...(c.title !== undefined ? { title: c.title } : {}),
        ...(c.description !== undefined ? { description: c.description } : {}),
        ...(c.priceMinor !== undefined ? { priceMinor: c.priceMinor } : {}),
      }),
    );
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.remove(productId, variantId));
  }

  snapshotListing(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>> {
    const { variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.snapshot(variantId));
  }

  getListingDetails(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ description?: string; photoUrls: readonly string[]; brand?: string; barcode?: string }>> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.details(productId, variantId));
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const ids = refs.map((r) => idsOf(r).variantId);
    const r = await this.withCatalogue(account, (c) => c.quantities(ids));
    if (r.kind !== "ok") return r;
    const out = new Map<string, number>();
    refs.forEach((ref, i) => {
      const q = r.value.get(ids[i] ?? "") ?? 0;
      // Left out when Shopify keeps no count: there is nothing to compare with Mastore's.
      if (q !== UNTRACKED) out.set(ref.externalListingId, q);
    });
    return { kind: "ok", value: out };
  }

  subscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    const shop = this.shopOf(account);
    return shop ? hooks.subscribe(this.cfg, shop, account.credentials.accessToken) : Promise.resolve(NOT_CONNECTED);
  }

  unsubscribeSellerEvents(account: AccountContext): Promise<PushResult> {
    const shop = this.shopOf(account);
    return shop ? hooks.unsubscribe(this.cfg, shop, account.credentials.accessToken) : Promise.resolve(NOT_CONNECTED);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    const topic = hooks.topicOf(request.headers) || "UNREADABLE";
    const externalEventId = hooks.eventIdOf(request.headers) ?? "shopify:unreadable";
    if (!hooks.signatureValid(this.cfg.apiSecret, request.headers, request.rawBody)) {
      return { valid: false, externalEventId, topic };
    }
    const shop = normaliseShop(hooks.shopOf(request.headers));
    let body: Record<string, unknown> | null = null;
    try {
      body = asRecord(hooks.parseJson(request.rawBody));
    } catch {
      body = null;
    }
    // An order event names its order, so the ingest job can fetch it when the event alone is not enough.
    const orderId = ORDER_TOPICS.has(topic) ? body?.id : topic === "refunds/create" ? body?.order_id : undefined;
    return {
      valid: true,
      externalEventId,
      topic,
      ...(shop ? { externalAccountId: shop } : {}),
      ...(typeof orderId === "string" || typeof orderId === "number" ? { externalOrderId: String(orderId) } : {}),
    };
  }

  /** Webhook JSON with its long ids kept whole (see webhooks.parseJson). */
  parseBody(raw: string): unknown {
    return hooks.parseJson(raw);
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    const now = nowOf(this.cfg);
    const body = asRecord(payload);
    if (!body) return [];
    // The store removed Mastore.
    if (topic === "app/uninstalled") return [{ type: "auth_revoked", occurredAt: now.toISOString() }];
    if (ORDER_TOPICS.has(topic)) {
      // Null: placed by another app, so only the API can say whether it is a marketplace's copy.
      // Nothing is returned and the ingest job fetches the order through pullOrder.
      return orders.restOrderToInbound(body, now) ?? [];
    }
    if (topic === "refunds/create") return orders.restRefundToInbound(body, now);
    // A product was edited. Title, price and status are followed; stock is not, because Shopify raises
    // this event for a sale's own stock change too, and the sale is already counted from the order.
    if (topic === "products/update") {
      const productId = body.id;
      const variants = Array.isArray(body.variants) ? (body.variants as { id?: unknown }[]) : [];
      if (typeof productId !== "number" && typeof productId !== "string") return [];
      const at =
        typeof body.updated_at === "string" && !Number.isNaN(Date.parse(body.updated_at))
          ? new Date(body.updated_at).toISOString()
          : now.toISOString();
      return variants
        .filter((v) => typeof v.id === "number" || typeof v.id === "string")
        .map((v) => ({
          type: "listing_changed" as const,
          externalListingId: `${String(productId)}_${String(v.id)}`,
          occurredAt: at,
          detailsOnly: true,
        }));
    }
    return [];
  }

  async pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const shop = this.shopOf(account);
    if (!shop) return NOT_CONNECTED;
    return orders.getOrder(this.cfg, shop, account.credentials.accessToken, orderId);
  }

  async pullOrders(
    account: AccountContext,
    sinceIso: string,
    cursor?: string,
  ): Promise<PushResult<Page<NormalisedInbound>>> {
    const shop = this.shopOf(account);
    if (!shop) return NOT_CONNECTED;
    return orders.pullOrders(this.cfg, shop, account.credentials.accessToken, sinceIso, cursor);
  }
}

/** For the webhook route: whether a Shopify delivery is signed, checked before it is acknowledged. */
export function shopifySignatureValid(
  apiSecret: string,
  headers: Readonly<Record<string, string>>,
  rawBody: string,
): boolean {
  return hooks.signatureValid(apiSecret, headers, rawBody);
}

export { eventIdOf as shopifyEventId, PRIVACY_TOPICS } from "./webhooks";
