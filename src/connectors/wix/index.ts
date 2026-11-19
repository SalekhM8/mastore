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
import { installUrl, mintToken, verifySignedInstance } from "./auth";
import { type Catalogue, catalogVersion, forgetVersion } from "./catalogue";
import { listingId, MARKETPLACE, NO_VARIANT, STORES_APP_ID, splitListingId, type WixConfig } from "./config";
import { getJson, nowOf } from "./http";
import * as orders from "./orders";
import { V1Catalogue } from "./v1";
import { V3Catalogue } from "./v3";
import { decodeEvent, signatureValid, type WixEvent } from "./webhooks";

export { resetVersionCache } from "./catalogue";
export type { WixConfig } from "./config";

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(80),
  title: z.string().min(1),
  description: z.string().optional(),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().min(0),
  condition: z.string().optional(),
  photoUrls: z.array(z.string().url()).optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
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

/** Stock-change reasons that mean the seller edited stock in Wix. ORDER and REVERT_INVENTORY_CHANGE do not. */
const ORDER_TOPICS = new Set(["wix.ecom.v1.order_approved", "wix.ecom.v1.order_canceled"]);

/** A sale whose Wix order line named no variant. */
function missingVariant(i: NormalisedInbound): i is Extract<NormalisedInbound, { type: "sale" }> {
  return i.type === "sale" && splitListingId(i.externalListingId).variantId === NO_VARIANT;
}

const HAND_EDIT = new Set(["MANUAL", "UNKNOWN"]);

const NOT_INSTALLED: PushResult<never> = {
  kind: "auth_revoked",
  message: "This Wix site has no record of Mastore being installed. Reconnect it from the Marketplaces page.",
};

function idsOf(listing: ListingRef): { productId: string; variantId: string } {
  const productId = listing.externalIds.productId;
  const variantId = listing.externalIds.variantId;
  return productId && variantId ? { productId, variantId } : splitListingId(listing.externalListingId);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Wix spells an event's contents two ways (`entity` and `entityAsJson`, and so on). */
function entityOf(data: Record<string, unknown>): {
  entity: Record<string, unknown> | null;
  body: Record<string, unknown> | null;
} {
  const created = asRecord(data.createdEvent);
  const updated = asRecord(data.updatedEvent);
  const deleted = asRecord(data.deletedEvent);
  const action = asRecord(data.actionEvent);
  return {
    entity:
      asRecord(created?.entity ?? created?.entityAsJson) ??
      asRecord(updated?.currentEntity ?? updated?.currentEntityAsJson) ??
      asRecord(deleted?.deletedEntity ?? deleted?.deletedEntityAsJson),
    body: asRecord(action?.body ?? action?.bodyAsJson),
  };
}

/**
 * Wix (a seller's own website, on Wix Stores). The seller installs Mastore's Wix app on their site;
 * from then on a four-hour token is minted for that site whenever one is needed. Orders arrive as
 * signed webhooks, with a poll as the backstop. Both of Wix's catalogue systems are supported; see
 * catalogue.ts. A Mastore listing here is one variant of one Wix product. See README.md.
 */
export class WixConnector implements ChannelConnector {
  readonly channel = "storefront" as const;

  constructor(private readonly cfg: WixConfig) {}

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: true, createListings: true, priceUpdates: true, auth: "oauth" };
  }

  buildAuthorizeUrl(input: { state: string; redirectUri: string }): URL | null {
    return installUrl(this.cfg, input);
  }

  /**
   * Wix has no code to exchange. It sends back the site's instance id with a signed copy; the signed
   * copy is what is believed. `code` is the instance id as it appeared in the address.
   */
  async exchangeAuthCode(input: {
    code: string;
    redirectUri: string;
    params?: Readonly<Record<string, string>>;
  }): Promise<PushResult<CredentialBundle>> {
    const signed = input.params?.signedInstance;
    const vouched = signed ? verifySignedInstance(signed, this.cfg.appSecret) : null;
    if (!vouched || vouched !== input.code) {
      return {
        kind: "terminal",
        code: "wix.install.unverified",
        messageForSeller: "Wix did not confirm the install. Start again from the Marketplaces page.",
      };
    }
    return mintToken(this.cfg, vouched);
  }

  async refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    const instanceId = bundle.extra?.instanceId;
    if (!instanceId) return NOT_INSTALLED;
    return mintToken(this.cfg, instanceId);
  }

  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const instanceId = bundle.extra?.instanceId;
    if (!instanceId) return NOT_INSTALLED;
    const res = await getJson(this.cfg, bundle.accessToken, "/apps/v1/instance", "site lookup");
    if (res.kind !== "ok") return res;
    const site = asRecord(asRecord(res.value)?.site);
    const currency = typeof site?.paymentCurrency === "string" ? site.paymentCurrency.toUpperCase() : "";
    // Mastore keeps every price in pounds; a store selling in another currency would be mispriced.
    if (currency && currency !== "GBP") {
      return {
        kind: "terminal",
        code: "wix.currency",
        messageForSeller: `Mastore works in pounds, and this Wix site sells in ${currency}. Only a site that sells in GBP can be connected.`,
      };
    }
    forgetVersion(instanceId);
    const version = await catalogVersion(this.cfg, bundle.accessToken, instanceId);
    if (version.kind !== "ok") return version;
    const name =
      typeof site?.siteDisplayName === "string" && site.siteDisplayName.trim()
        ? site.siteDisplayName.trim()
        : "Wix store";
    return { kind: "ok", value: { externalAccountId: instanceId, displayName: name, marketplace: MARKETPLACE } };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = nowOf(this.cfg).toISOString();
    const res = await getJson(
      this.cfg,
      account.credentials.accessToken,
      "/stores/v3/provision/version",
      "health check",
    );
    if (res.kind !== "ok") {
      return {
        ok: false,
        checkedAt,
        detail: res.kind === "retryable" ? res.message : res.kind === "terminal" ? res.messageForSeller : res.kind,
      };
    }
    const v = (res.value as { catalogVersion?: string } | undefined)?.catalogVersion;
    if (v === "STORES_NOT_INSTALLED") return { ok: false, checkedAt, detail: "Wix Stores is no longer on this site" };
    return { ok: true, checkedAt };
  }

  private async catalogue(account: AccountContext): Promise<PushResult<Catalogue>> {
    const version = await catalogVersion(this.cfg, account.credentials.accessToken, account.externalAccountId);
    if (version.kind !== "ok") return version;
    return {
      kind: "ok",
      value:
        version.value === "v3"
          ? new V3Catalogue(this.cfg, account.credentials.accessToken)
          : new V1Catalogue(this.cfg, account.credentials.accessToken),
    };
  }

  /**
   * Runs one catalogue call. If it fails in the way a site that has just moved from the first
   * catalogue to the newer one would fail, the answer is forgotten and the call is made once more.
   */
  private async withCatalogue<T>(
    account: AccountContext,
    run: (c: Catalogue) => Promise<PushResult<T>>,
  ): Promise<PushResult<T>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const c = await this.catalogue(account);
      if (c.kind !== "ok") return c;
      const r = await run(c.value);
      const wrongCatalogue =
        r.kind === "terminal" &&
        (/catalog_v[13]_site|http_428|failed_precondition/.test(r.code) || /catalog v[13]/i.test(r.messageForSeller));
      if (!wrongCatalogue || attempt === 1) return r;
      forgetVersion(account.externalAccountId);
    }
    return { kind: "retryable", message: "Wix catalogue changed during the call" };
  }

  async listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    // The cursor remembers which catalogue it belongs to, so a move between them restarts the walk.
    const m = cursor ? /^(v1|v3):([\s\S]*)$/.exec(cursor) : null;
    const c = await this.catalogue(account);
    if (c.kind !== "ok") return c;
    const version = c.value instanceof V3Catalogue ? "v3" : "v1";
    const inner = m && m[1] === version ? m[2] : undefined;
    const page = await c.value.listPage(inner || undefined);
    if (page.kind !== "ok") return page;
    return {
      kind: "ok",
      value: page.value.nextCursor
        ? { items: page.value.items, nextCursor: `${version}:${page.value.nextCursor}` }
        : { items: page.value.items },
    };
  }

  async getRemoteListing(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>> {
    const { productId } = splitListingId(externalListingId);
    const r = await this.withCatalogue(account, (c) => c.getListings(productId));
    if (r.kind !== "ok") return r;
    const hit = r.value.find((l) => l.externalListingId === externalListingId);
    if (!hit) {
      return {
        kind: "terminal",
        code: "wix.not_found",
        messageForSeller: "Wix could not find this product. It may have been deleted on Wix.",
      };
    }
    return { kind: "ok", value: hit };
  }

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.setStock(productId, variantId, quantity));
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
        code: "wix.draft.shape",
        messageForSeller: `The listing is missing something Wix needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.storefront ?? {}) };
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
      }),
    );
  }

  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "wix.changes.shape",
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
        ...(c.photoUrls !== undefined ? { photoUrls: c.photoUrls } : {}),
      }),
    );
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.remove(productId, variantId));
  }

  snapshotListing(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>> {
    const { productId, variantId } = idsOf(listing);
    return this.withCatalogue(account, (c) => c.snapshot(productId, variantId));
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
    const ids = refs.map(idsOf);
    const r = await this.withCatalogue(account, (c) => c.quantities(ids));
    if (r.kind !== "ok") return r;
    const out = new Map<string, number>();
    refs.forEach((ref, i) => {
      const id = ids[i];
      if (id) out.set(ref.externalListingId, r.value.get(listingId(id.productId, id.variantId)) ?? 0);
    });
    return { kind: "ok", value: out };
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    const event = decodeEvent(request.rawBody);
    if (!event || !signatureValid(this.cfg, request.rawBody)) {
      return {
        valid: false,
        externalEventId: event?.eventId ?? "wix:unreadable",
        topic: event?.eventType ?? "UNREADABLE",
      };
    }
    // An order event names its order, so the ingest job can fetch it when the event alone is not enough.
    const orderId =
      ORDER_TOPICS.has(event.eventType) && typeof event.data.entityId === "string" ? event.data.entityId : undefined;
    return {
      valid: true,
      externalEventId: event.eventId,
      topic: event.eventType,
      externalAccountId: event.instanceId,
      ...(orderId ? { externalOrderId: orderId } : {}),
    };
  }

  /** The body is a signed token, not JSON: hand parseInbound the event inside it. */
  parseBody(raw: string): unknown {
    return decodeEvent(raw);
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    const event = payload as WixEvent | null;
    if (!event || typeof event !== "object" || !event.data) return [];
    const now = nowOf(this.cfg);
    const occurredAt =
      typeof event.data.eventTime === "string" && !Number.isNaN(Date.parse(event.data.eventTime))
        ? new Date(event.data.eventTime).toISOString()
        : now.toISOString();

    // The site removed Mastore.
    if (topic === "AppRemoved") return [{ type: "auth_revoked", occurredAt }];

    if (ORDER_TOPICS.has(topic)) {
      const restockAll = orders.restockAllOfEvent(event.data);
      const out = orders.orderToInbound(
        orders.orderOfEvent(event.data),
        now,
        restockAll === undefined ? {} : { restockAll },
      );
      // A line for a product without options names no variant (seen on a live V3 store, 17 Nov 2026),
      // and only Wix can say which variant that is. Hand back nothing so the ingest job fetches the
      // order through pullOrder, which asks Wix.
      return out.some(missingVariant) ? [] : out;
    }

    const { entity, body } = entityOf(event.data);
    const changed = (
      productId: string,
      variantId: string,
      extra: { detailsOnly?: boolean; status?: "ended" } = {},
    ): NormalisedInbound => ({
      type: "listing_changed",
      externalListingId: listingId(productId, variantId),
      occurredAt,
      ...extra,
    });

    // Newer catalogue: stock changed. An order's own stock drop arrives here too and must not be
    // counted twice, and so do Mastore's own updates. Only a change the seller made by hand in Wix
    // is followed; the live count is then read from Wix. Wix documents MANUAL for a hand edit, but an
    // edit in the Wix dashboard arrives as UNKNOWN (seen on a live store, 17 Nov 2026), so both count.
    if (topic === "wix.stores.catalog.v3.inventory_item_updated_with_reason") {
      const item = asRecord(body?.currentEntity);
      const reason = typeof body?.reason === "string" ? body.reason : "";
      const by = typeof body?.appId === "string" ? body.appId : "";
      if (!HAND_EDIT.has(reason) || by === this.cfg.appId) return [];
      if (typeof item?.productId !== "string" || typeof item?.variantId !== "string") return [];
      return [changed(item.productId, item.variantId)];
    }

    // Newer catalogue: a product was added, edited or deleted. Title, price and status are followed;
    // stock is not read here, because a product edit says nothing about stock.
    if (
      topic === "wix.stores.catalog.v3.product_created" ||
      topic === "wix.stores.catalog.v3.product_updated" ||
      topic === "wix.stores.catalog.v3.product_deleted"
    ) {
      const productId =
        typeof entity?.id === "string" ? entity.id : typeof event.data.entityId === "string" ? event.data.entityId : "";
      const variants = (asRecord(entity?.variantsInfo)?.variants as { id?: unknown }[] | undefined) ?? [];
      if (!productId) return [];
      const extra = topic.endsWith("_deleted") ? { status: "ended" as const } : { detailsOnly: true };
      return variants.filter((v) => typeof v.id === "string").map((v) => changed(productId, v.id as string, extra));
    }

    // First catalogue: a product or its variants changed. It names what changed, not the new values.
    if (topic === "com.wix.ecommerce.catalog.api.v1.VariantsChanged") {
      const productId = typeof event.data.productId === "string" ? event.data.productId : "";
      const variants = (event.data.variants as { variantId?: unknown }[] | undefined) ?? [];
      if (!productId) return [];
      return variants
        .filter((v) => typeof v.variantId === "string")
        .map((v) => changed(productId, v.variantId as string, { detailsOnly: true }));
    }
    if (
      topic === "com.wix.ecommerce.catalog.api.v1.ProductChanged" ||
      topic === "com.wix.ecommerce.catalog.api.v1.ProductCreated"
    ) {
      const productId = typeof event.data.productId === "string" ? event.data.productId : "";
      return productId ? [changed(productId, NO_VARIANT, { detailsOnly: true })] : [];
    }
    if (topic === "com.wix.ecommerce.catalog.api.v1.ProductDeleted") {
      const productId = typeof event.data.productId === "string" ? event.data.productId : "";
      return productId ? [changed(productId, NO_VARIANT, { status: "ended" })] : [];
    }
    // First-catalogue stock events carry no reason, so an order's drop cannot be told from a hand
    // edit. They are not applied: the order itself moves the stock, and the regular check catches drift.
    return [];
  }

  async pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const r = await orders.getOrder(this.cfg, account.credentials.accessToken, orderId);
    if (r.kind !== "ok") return r;
    return this.withVariants(account, r.value);
  }

  async pullOrders(
    account: AccountContext,
    sinceIso: string,
    cursor?: string,
  ): Promise<PushResult<Page<NormalisedInbound>>> {
    const r = await orders.pullOrders(this.cfg, account.credentials.accessToken, sinceIso, cursor);
    if (r.kind !== "ok") return r;
    const items = await this.withVariants(account, r.value.items);
    if (items.kind !== "ok") return items;
    return { kind: "ok", value: { ...r.value, items: items.value } };
  }

  /**
   * Sales whose order line named no variant get the product's own variant, when the product has
   * exactly one (the case Wix leaves the variant out for). A product with several keeps the line as
   * it is, so the ingest job reports it unmatched rather than guessing.
   */
  private async withVariants(
    account: AccountContext,
    items: readonly NormalisedInbound[],
  ): Promise<PushResult<NormalisedInbound[]>> {
    const products = new Set(items.filter(missingVariant).map((i) => splitListingId(i.externalListingId).productId));
    const only = new Map<string, string>();
    for (const productId of products) {
      const r = await this.withCatalogue(account, (c) => c.getListings(productId));
      if (r.kind !== "ok") return r;
      const [one, ...rest] = r.value;
      if (one && rest.length === 0) only.set(productId, one.externalListingId);
    }
    return {
      kind: "ok",
      value: items.map((i) =>
        missingVariant(i)
          ? { ...i, externalListingId: only.get(splitListingId(i.externalListingId).productId) ?? i.externalListingId }
          : i,
      ),
    };
  }
}

export { STORES_APP_ID };
