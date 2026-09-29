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
  WorkspaceId,
} from "@/domain/channels/types";
import type { AccountContext, ChannelConnector, ListingRef, RawWebhookRequest, WebhookVerification } from "../contract";
import * as auth from "./auth";
import { type DepopConfig, MARKETPLACE } from "./config";
import { apiUrl, exchange, headers } from "./http";
import * as orders from "./orders";
import * as products from "./products";
import { parseInbound, verify } from "./webhooks";

export type { DepopConfig } from "./config";
export { sign as signWebhook } from "./webhooks";

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(50),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(500_000),
  priceMinor: z.number().int().min(100),
  quantity: z.number().int().min(0),
  condition: z.string().optional(),
  photoUrls: z.array(z.string().url()).min(1).max(8),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});

const ListingChangesSchema = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  priceMinor: z.number().int().min(100).optional(),
  photoUrls: z.array(z.string().url()).max(8).optional(),
  condition: z.string().optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

function skuOf(listing: ListingRef): string {
  return listing.externalIds.sku ?? listing.externalListingId;
}

/**
 * Depop (UK). One shop per connected seller, keyed by Depop seller id. Listings are keyed by SKU
 * and sell one unit per line; a listing needs a Depop department and product type. Orders arrive
 * by webhook with the whole order in the payload, and by poll. See README.md in this folder.
 */
export class DepopConnector implements ChannelConnector {
  readonly channel = "depop" as const;

  constructor(private readonly cfg: DepopConfig) {}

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
    const state = input.params?.state;
    if (!state) {
      return Promise.resolve({
        kind: "terminal",
        code: "depop.oauth.no_state",
        messageForSeller: "Depop returned no state, so the sign-in could not be verified. Start again.",
      });
    }
    return auth.exchangeAuthCode(this.cfg, { code: input.code, redirectUri: input.redirectUri, state });
  }

  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    return auth.refreshCredentials(this.cfg, bundle);
  }

  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const res = await auth.getSellerIdentity(this.cfg, bundle);
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalAccountId: res.value.sellerId, displayName: `@${res.value.username}`, marketplace: MARKETPLACE },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const res = await exchange(this.cfg, apiUrl(this.cfg, "/api/v1/shop/"), {
      method: "GET",
      headers: headers(account.credentials.accessToken),
    });
    if (res.kind !== "ok") return { ok: false, checkedAt, detail: res.kind === "retryable" ? res.message : res.kind };
    const ok = res.value.status >= 200 && res.value.status < 300;
    return ok ? { ok, checkedAt } : { ok, checkedAt, detail: `Depop returned ${res.value.status}` };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    return products.listProducts(this.cfg, account.credentials.accessToken, cursor);
  }

  /** Zero marks the listing sold. A listing that is on sale is patched; anything else is re-listed via PUT. */
  async pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const token = account.credentials.accessToken;
    const sku = skuOf(listing);
    if (quantity <= 0) return products.markAsSold(this.cfg, token, sku);
    const current = await products.getProduct(this.cfg, token, sku);
    if (current.kind !== "ok") return current;
    if (current.value.status === "STATUS_ONSALE") {
      if (current.value.available === quantity) return { kind: "ok", value: undefined };
      return products.patch(this.cfg, token, sku, { quantity });
    }
    return products.restock(this.cfg, token, sku, quantity);
  }

  async pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    return products.patch(this.cfg, account.credentials.accessToken, skuOf(listing), { priceMinor });
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "depop.draft.shape",
        messageForSeller: `The listing is missing something Depop needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.depop ?? {}) };
    const department = (hints.depopDepartment ?? hints.depop_department ?? "").trim();
    const productType = (hints.depopProductType ?? hints.depop_product_type ?? "").trim();
    if (!department || !productType) {
      return {
        kind: "terminal",
        code: "depop.needs_category",
        messageForSeller:
          "Depop needs a department and product type for this item (for example menswear and tshirts). Add them on the product, then publish again.",
      };
    }
    const shipping = Number(hints.depopShippingGbp ?? hints.depop_shipping_gbp ?? "");
    const sizeSetId = Number(hints.depopSizeSetId ?? hints.depop_size_set_id ?? "");
    const sizeId = Number(hints.depopSizeId ?? hints.depop_size_id ?? "");
    const description = d.description.startsWith(d.title) ? d.description : `${d.title}\n\n${d.description}`;
    const res = await products.upsert(this.cfg, account.credentials.accessToken, {
      sku: d.sku,
      description,
      priceMinor: d.priceMinor,
      quantity: d.quantity,
      photoUrls: d.photoUrls,
      department,
      productType,
      condition: products.CONDITION_MAP[d.condition ?? "used_good"] ?? "used_good",
      brandName: d.brand?.trim() || "unbranded",
      countryCode: (hints.depopCountry ?? "GB").toUpperCase(),
      nationalShippingMinor: Number.isFinite(shipping) && shipping >= 0 ? Math.round(shipping * 100) : 0,
      ...(Number.isInteger(sizeSetId) && sizeSetId > 0 ? { sizeSetId } : {}),
      ...(Number.isInteger(sizeId) && sizeId > 0 ? { sizeId } : {}),
    });
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: {
        externalListingId: d.sku,
        externalIds: { sku: d.sku, productId: res.value.productId, slug: res.value.slug },
      },
    };
  }

  /** Price patches in place; anything else is a full re-PUT of the listing with the new details. */
  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "depop.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    const c = parsed.data;
    const token = account.credentials.accessToken;
    const sku = skuOf(listing);
    const needsPut =
      c.title !== undefined ||
      c.description !== undefined ||
      c.photoUrls !== undefined ||
      c.condition !== undefined ||
      c.brand !== undefined;
    if (!needsPut) {
      return c.priceMinor !== undefined
        ? products.patch(this.cfg, token, sku, { priceMinor: c.priceMinor })
        : { kind: "ok", value: undefined };
    }
    const current = await products.getProduct(this.cfg, token, sku);
    if (current.kind !== "ok") return current;
    const p = current.value.raw;
    const title = c.title;
    const body = c.description ?? p.description;
    const description = title
      ? body.startsWith(title)
        ? body
        : `${title}\n\n${body.replace(/^[^\n]*\n\n/, "")}`
      : body;
    return products
      .upsert(this.cfg, token, {
        sku,
        description,
        priceMinor: c.priceMinor ?? (current.value.priceMinor || 100),
        quantity: Math.max(1, current.value.available),
        photoUrls: c.photoUrls ?? p.pictures.map((pic) => pic.url),
        department: p.department,
        productType: p.product_type,
        condition: c.condition
          ? (products.CONDITION_MAP[c.condition] ?? "used_good")
          : ((p.condition as products.Condition | undefined) ?? "used_good"),
        brandName: c.brand?.trim() || p.brand || "unbranded",
        countryCode: p.address.country_code,
        nationalShippingMinor:
          p.national_shipping_cost !== undefined ? Math.round(Number(p.national_shipping_cost) * 100) : 0,
        ...(p.size_set_id ? { sizeSetId: p.size_set_id } : {}),
        ...(p.size_id ? { sizeId: p.size_id } : {}),
        colours: p.colour,
        attributes: p.attributes as Record<string, readonly string[]>,
      })
      .then((r) => (r.kind === "ok" ? { kind: "ok", value: undefined } : r));
  }

  async snapshotListing(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ available: number; priceMinor: number; title: string; status: "active" | "ended" }>> {
    const r = await products.getProduct(this.cfg, account.credentials.accessToken, skuOf(listing));
    if (r.kind === "terminal" && r.code === "depop.not_found") {
      return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    }
    if (r.kind !== "ok") return r;
    const gone = r.value.status.startsWith("STATUS_DELETED") || r.value.status.includes("BANNED");
    return {
      kind: "ok",
      value: {
        available: r.value.available,
        priceMinor: r.value.priceMinor,
        title: r.value.title,
        status: gone ? "ended" : "active",
      },
    };
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    return products.markAsSold(this.cfg, account.credentials.accessToken, skuOf(listing));
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    return verify(this.cfg, request);
  }

  async parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]> {
    return parseInbound(payload, topic);
  }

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
    const out = new Map<string, number>();
    for (const ref of refs) {
      const r = await products.getProduct(this.cfg, account.credentials.accessToken, skuOf(ref));
      if (r.kind === "terminal" && r.code === "depop.not_found") {
        out.set(ref.externalListingId, 0);
        continue;
      }
      if (r.kind !== "ok") return r;
      out.set(ref.externalListingId, r.value.available);
    }
    return { kind: "ok", value: out };
  }
}
