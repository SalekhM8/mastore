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
import type { AccountContext, ChannelConnector, ListingRef, RawWebhookRequest, WebhookVerification } from "../contract";
import { MARKETPLACE, type OnBuyConfig } from "./config";
import { accessToken, apiUrl, classify, exchange, headers, type Keys } from "./http";
import * as listings from "./listings";
import * as orders from "./orders";
import { Seller } from "./schemas";

export type { OnBuyConfig } from "./config";
export { resetTokenCache } from "./http";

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

const NO_KEYS: PushResult = {
  kind: "auth_revoked",
  message: "This OnBuy account has no API keys on record. Reconnect it from the Channels page.",
};

function keysOf(bundle: CredentialBundle): Keys | null {
  const consumerKey = bundle.extra?.consumerKey;
  const secretKey = bundle.extra?.secretKey;
  return consumerKey && secretKey ? { consumerKey, secretKey } : null;
}

function skuOf(listing: ListingRef): string {
  return listing.externalIds.sku ?? listing.externalListingId;
}

/**
 * OnBuy (UK). Token auth: the seller pastes the consumer and secret keys from the Seller Control
 * Panel, and a short-lived access token is requested per process. Offers attach to catalogue
 * products found by barcode. No webhooks exist; the order poll is the inbound path. See README.md.
 */
export class OnBuyConnector implements ChannelConnector {
  readonly channel = "onbuy" as const;

  constructor(private readonly cfg: OnBuyConfig) {}

  capabilities(): ChannelCapabilities {
    return { multiQuantity: true, webhooks: false, createListings: true, priceUpdates: true, auth: "token" };
  }

  buildAuthorizeUrl(): URL | null {
    return null;
  }

  async exchangeAuthCode(): Promise<PushResult<CredentialBundle>> {
    return {
      kind: "terminal",
      code: "onbuy.no_oauth",
      messageForSeller: "OnBuy connects with pasted API keys, not a sign-in.",
    };
  }

  /** Keys do not expire; a token is fetched fresh by each process. Nothing to rotate. */
  async refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
    const keys = keysOf(bundle);
    if (!keys) return NO_KEYS as PushResult<never>;
    const token = await accessToken(this.cfg, keys);
    if (token.kind !== "ok") return token;
    return { kind: "ok", value: { ...bundle, accessToken: token.value } };
  }

  private async token(bundle: CredentialBundle): Promise<PushResult<string>> {
    const keys = keysOf(bundle);
    if (!keys) return NO_KEYS as PushResult<never>;
    return accessToken(this.cfg, keys);
  }

  /** The seller id comes from the Seller Control Panel; OnBuy confirms it and gives the trading name. */
  async identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>> {
    const sellerId = bundle.extra?.sellerId?.trim();
    if (!sellerId) {
      return {
        kind: "terminal",
        code: "onbuy.identity.no_seller_id",
        messageForSeller: "Enter the seller id shown on OnBuy's API settings page.",
      };
    }
    const token = await this.token(bundle);
    if (token.kind !== "ok") return token;
    const res = await exchange(this.cfg, apiUrl(`/sellers/${encodeURIComponent(sellerId)}`), {
      method: "GET",
      headers: headers(this.cfg, token.value),
    });
    if (res.kind !== "ok") return res;
    const x = res.value;
    if (x.status < 200 || x.status >= 300) return classify(x, "seller lookup");
    const parsed = Seller.safeParse(x.json);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "onbuy.identity.shape",
        messageForSeller: "OnBuy returned an unexpected seller record.",
      };
    }
    const d = parsed.data.data;
    return {
      kind: "ok",
      value: {
        externalAccountId: String(d.seller_id),
        displayName: d.seller_name ?? d.company_name ?? String(d.seller_id),
        marketplace: MARKETPLACE,
      },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return { ok: false, checkedAt, detail: token.kind };
    const res = await exchange(this.cfg, apiUrl(`/sellers/${encodeURIComponent(account.externalAccountId)}`), {
      method: "GET",
      headers: headers(this.cfg, token.value),
    });
    if (res.kind !== "ok") return { ok: false, checkedAt, detail: res.kind === "retryable" ? res.message : res.kind };
    const ok = res.value.status >= 200 && res.value.status < 300;
    return ok ? { ok, checkedAt } : { ok, checkedAt, detail: `OnBuy returned ${res.value.status}` };
  }

  async listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    return listings.listListings(this.cfg, token.value, cursor ? Number(cursor) : 0);
  }

  async pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    return listings.updateBySku(this.cfg, token.value, skuOf(listing), { stock: Math.max(0, quantity) });
  }

  async pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    return listings.updateBySku(this.cfg, token.value, skuOf(listing), { priceMinor });
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "onbuy.draft.shape",
        messageForSeller: `The listing is missing something OnBuy needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.onbuy ?? {}) };
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;

    let opc = (hints.opc ?? hints.onbuy_opc ?? "").trim();
    const barcode = (hints.barcode ?? "").replace(/[\s-]/g, "");
    if (!opc && barcode) {
      const found = await listings.findProductByBarcode(this.cfg, token.value, barcode);
      if (found.kind !== "ok") return found;
      if (!found.value) {
        return {
          kind: "terminal",
          code: "onbuy.barcode_not_found",
          messageForSeller: `OnBuy has no catalogue product for barcode ${barcode}. Add the product's OnBuy code (OPC) to the product, or ask OnBuy to add the product.`,
        };
      }
      opc = found.value;
    }
    if (!opc) {
      return {
        kind: "terminal",
        code: "onbuy.needs_barcode",
        messageForSeller:
          "OnBuy lists against its catalogue. Add the product's barcode (EAN) or OnBuy product code, then publish again.",
      };
    }
    const condition = listings.CONDITION_MAP[d.condition ?? "new"] ?? "new";
    const handling = Number(hints.onbuy_handling_days ?? "1");
    const created = await listings.createOffer(this.cfg, token.value, {
      opc,
      sku: d.sku,
      condition,
      priceMinor: d.priceMinor,
      stock: d.quantity,
      handlingDays: Number.isInteger(handling) && handling >= 0 ? handling : 1,
    });
    if (created.kind !== "ok") return created;
    return { kind: "ok", value: { externalListingId: d.sku, externalIds: { sku: d.sku, opc, condition } } };
  }

  /** Only price is the seller's to change; title, description and photos belong to OnBuy's catalogue entry. */
  async updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "onbuy.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      };
    }
    if (parsed.data.priceMinor === undefined) return { kind: "ok", value: undefined };
    return this.pushPrice(account, listing, parsed.data.priceMinor);
  }

  async snapshotListing(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ available: number; priceMinor: number; title: string; status: "active" | "ended" }>> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    const r = await listings.getListing(this.cfg, token.value, skuOf(listing));
    if (r.kind !== "ok") return r;
    if (!r.value) return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    return {
      kind: "ok",
      value: { available: r.value.available, priceMinor: r.value.priceMinor, title: r.value.title, status: "active" },
    };
  }

  /** Stock to zero. Deleting by SKU is permanent and would lose the offer's history, so it is not used. */
  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    return this.pushStock(account, listing, 0);
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    return { valid: false, externalEventId: `onbuy:${request.rawBody.length}`, topic: "UNSUPPORTED" };
  }

  async parseInbound(): Promise<readonly NormalisedInbound[]> {
    return [];
  }

  async pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    return orders.getOrder(this.cfg, token.value, orderId);
  }

  async pullOrders(
    account: AccountContext,
    sinceIso: string,
    cursor?: string,
  ): Promise<PushResult<Page<NormalisedInbound>>> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    return orders.pullOrders(this.cfg, token.value, sinceIso, cursor);
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const token = await this.token(account.credentials);
    if (token.kind !== "ok") return token;
    const out = new Map<string, number>();
    for (const ref of refs) {
      const r = await listings.getListing(this.cfg, token.value, skuOf(ref));
      if (r.kind !== "ok") return r;
      out.set(ref.externalListingId, r.value?.available ?? 0);
    }
    return { kind: "ok", value: out };
  }
}
