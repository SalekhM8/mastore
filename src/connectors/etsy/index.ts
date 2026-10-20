import { z } from "zod";
import { isIsbn, type Requirement, type SharedDetails } from "@/domain/catalogue/requirements";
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
  ReadinessItem,
  WebhookVerification,
} from "../contract";
import * as auth from "./auth";
import { type EtsyConfig, MARKETPLACE } from "./config";
import { apiUrl, exchange, headers } from "./http";
import * as listings from "./listings";
import * as orders from "./orders";
import * as taxonomy from "./taxonomy";
import { verify } from "./webhooks";

export type { EtsyConfig } from "./config";
export { sign as signWebhook } from "./webhooks";

const WHEN_MADE = [
  "made_to_order",
  "2020_2026",
  "2010_2019",
  "2007_2009",
  "before_2007",
  "2000_2006",
  "1990s",
  "1980s",
  "1970s",
  "1960s",
  "1950s",
  "1940s",
  "1930s",
  "1920s",
  "1910s",
  "1900s",
  "1800s",
  "1700s",
  "before_1700",
] as const;

const ListingDraftSchema = z.object({
  sku: z.string().min(1).max(32),
  title: z.string().min(1).max(140),
  description: z.string().min(1).max(500_000),
  priceMinor: z.number().int().positive(),
  quantity: z.number().int().min(0),
  condition: z.string().optional(),
  photoUrls: z.array(z.string().url()).max(10),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
  channelHints: z.record(z.string(), z.record(z.string(), z.string())).optional(),
});

const ListingChangesSchema = z.object({
  title: z.string().min(1).max(140).optional(),
  description: z.string().min(1).max(500_000).optional(),
  priceMinor: z.number().int().positive().optional(),
  photoUrls: z.array(z.string().url()).max(10).optional(),
  condition: z.string().optional(),
  brand: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});

function idOf(listing: ListingRef): string {
  return listing.externalIds.listingId ?? listing.externalListingId;
}

/**
 * Etsy. One shop per connected account, keyed by shop id. Listings must sit in an Etsy category
 * (taxonomy id) and be handmade, vintage (20+ years) or a craft supply, so the product carries
 * those as attributes. Sales arrive by webhook (order.paid) with a receipt fetch, and by poll.
 * See README.md in this folder.
 */
/** How soon the seller dispatches, as Etsy processing profiles express it. */
const DISPATCH = [
  { value: "1-2", label: "1–2 days", processing: { readiness: "ready_to_ship", min: 1, max: 2 } },
  { value: "1-3", label: "1–3 days", processing: { readiness: "ready_to_ship", min: 1, max: 3 } },
  { value: "3-5", label: "3–5 days", processing: { readiness: "ready_to_ship", min: 3, max: 5 } },
  { value: "5-10", label: "1–2 weeks (made to order)", processing: { readiness: "made_to_order", min: 5, max: 10 } },
] as const;

export class EtsyConnector implements ChannelConnector {
  readonly channel = "etsy" as const;

  async suggestCategories(_account: AccountContext, product: SharedDetails): Promise<PushResult<CategoryOption[]>> {
    // An ISBN says it is a book even when the title does not ("Allah and Me-Autumn Edition" found no
    // category on 20 Oct 2026); a children's book says so in its description.
    const isBook = isIsbn(product.barcode);
    const forChildren = /\b(child|children|kids?|aged|ages \d|toddlers?|baby|babies|nursery)\b/i.test(
      `${product.title} ${product.description ?? ""}`,
    );
    const bookWords = isBook ? (forChildren ? "children's books" : "books") : "";
    const r = await taxonomy.match(this.cfg, [product.title, product.material, bookWords].filter(Boolean).join(" "));
    // "Books" alone narrows it to Etsy's book shelves but not which one (humour, poetry, history...):
    // offered, never picked for the seller.
    if (r.kind === "ok" && isBook && !forChildren)
      return { kind: "ok", value: r.value.map((c) => ({ ...c, confident: false })) };
    return r;
  }

  searchCategories(_account: AccountContext, query: string): Promise<PushResult<CategoryOption[]>> {
    return taxonomy.match(this.cfg, query, 20);
  }

  /** Etsy's own questions. Shop defaults come from the account settings set once at connect. */
  listingQuestions(account: AccountContext): Requirement[] {
    const d = (account.settings.defaults ?? {}) as Record<string, string | undefined>;
    return [
      {
        name: "etsy_who_made",
        label: "Who made it?",
        required: true,
        selectionOnly: true,
        values: ["i_did", "collective", "someone_else"],
        valueLabels: ["I did", "A member of my shop", "Another company or person"],
        ...(d.etsy_who_made ? { defaultValue: d.etsy_who_made } : {}),
      },
      {
        name: "etsy_is_supply",
        label: "What is it?",
        required: true,
        selectionOnly: true,
        values: ["false", "true"],
        valueLabels: ["A finished product", "A supply or tool to make things"],
        ...(d.etsy_is_supply ? { defaultValue: d.etsy_is_supply } : {}),
      },
      {
        name: "etsy_when_made",
        label: "When was it made?",
        required: true,
        selectionOnly: true,
        values: [...WHEN_MADE],
        valueLabels: WHEN_MADE.map((w) =>
          w === "made_to_order"
            ? "Made to order"
            : w === "before_1700"
              ? "Before 1700"
              : w === "before_2007"
                ? "Before 2007"
                : w.replace("_", " to "),
        ),
        ...(d.etsy_when_made ? { defaultValue: d.etsy_when_made } : {}),
      },
      {
        // Etsy needs a processing profile on every physical listing; Mastore finds or makes the matching one.
        name: "etsy_dispatch",
        label: "Dispatched within",
        required: true,
        selectionOnly: true,
        values: [...DISPATCH.map((x) => x.value)],
        valueLabels: DISPATCH.map((x) => x.label),
        ...(d.etsy_dispatch ? { defaultValue: d.etsy_dispatch } : {}),
      },
    ];
  }

  constructor(private readonly cfg: EtsyConfig) {}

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
        code: "etsy.oauth.no_state",
        messageForSeller: "Etsy returned no state, so the sign-in could not be verified. Start again.",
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
    const res = await auth.getShopIdentity(this.cfg, bundle);
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalAccountId: res.value.shopId, displayName: res.value.shopName, marketplace: MARKETPLACE },
    };
  }

  async healthCheck(account: AccountContext): Promise<HealthReport> {
    const checkedAt = (this.cfg.now ? this.cfg.now() : new Date()).toISOString();
    const res = await exchange(this.cfg, apiUrl(`/shops/${encodeURIComponent(account.externalAccountId)}`), {
      method: "GET",
      headers: headers(this.cfg, account.credentials.accessToken),
    });
    if (res.kind !== "ok") return { ok: false, checkedAt, detail: res.kind === "retryable" ? res.message : res.kind };
    const ok = res.value.status >= 200 && res.value.status < 300;
    return ok ? { ok, checkedAt } : { ok, checkedAt, detail: `Etsy returned ${res.value.status}` };
  }

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>> {
    return listings.listShopListings(
      this.cfg,
      account.credentials.accessToken,
      account.externalAccountId,
      cursor ? Number(cursor) : 0,
    );
  }

  /** Quantity on the inventory. A listing Etsy sold out or we deactivated comes back when stock returns. */
  async pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult> {
    const token = account.credentials.accessToken;
    const id = idOf(listing);
    if (quantity <= 0) return listings.deactivate(this.cfg, token, account.externalAccountId, id);
    const set = await listings.setQuantity(this.cfg, token, id, quantity);
    if (set.kind !== "ok") return set;
    const snap = await listings.getListing(this.cfg, token, id);
    if (snap.kind === "ok" && (snap.value.state === "inactive" || snap.value.state === "sold_out")) {
      return listings.setState(this.cfg, token, account.externalAccountId, id, "active");
    }
    return set;
  }

  pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult> {
    return listings.setPrice(this.cfg, account.credentials.accessToken, idOf(listing), priceMinor);
  }

  async createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>> {
    const parsed = ListingDraftSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "etsy.draft.shape",
        messageForSeller: `The listing is missing something Etsy needs: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`,
      };
    }
    const d = parsed.data;
    const hints = { ...(d.attributes ?? {}), ...(d.channelHints?.etsy ?? {}) };
    // An explicit Etsy hint, in any of its spellings, wins over the product's stored attribute.
    const pick = (...keys: string[]): string | undefined => {
      const etsy = d.channelHints?.etsy ?? {};
      for (const k of keys) if (etsy[k]) return etsy[k];
      for (const k of keys) if (d.attributes?.[k]) return d.attributes[k];
      return undefined;
    };
    const taxonomyId = Number(hints.etsyTaxonomyId ?? hints.etsy_taxonomy_id ?? hints.taxonomyId ?? "");
    if (!Number.isInteger(taxonomyId) || taxonomyId <= 0) {
      return {
        kind: "terminal",
        code: "etsy.needs_taxonomy",
        messageForSeller:
          "Etsy needs a category for this product. Add the Etsy category id on the product, then publish again.",
      };
    }
    const whenMadeRaw = pick("etsyWhenMade", "etsy_when_made", "whenMade");
    const whenMade = (WHEN_MADE as readonly string[]).includes(whenMadeRaw ?? "")
      ? (whenMadeRaw as listings.WhenMade)
      : d.condition === "new"
        ? "2020_2026"
        : "before_2007";
    const whoMadeRaw = pick("etsyWhoMade", "etsy_who_made", "whoMade");
    if (whoMadeRaw !== "i_did" && whoMadeRaw !== "collective" && whoMadeRaw !== "someone_else") {
      return {
        kind: "terminal",
        code: "etsy.needs_who_made",
        messageForSeller: "Etsy needs to know who made this item. Choose it under Etsy in Edit details.",
      };
    }
    const whoMade: listings.WhoMade = whoMadeRaw;
    const isSupply = pick("etsyIsSupply", "etsy_is_supply") === "true";
    const dispatch = DISPATCH.find((x) => x.value === pick("etsyDispatch", "etsy_dispatch")) ?? DISPATCH[1];
    const res = await listings.createListing(this.cfg, account.credentials.accessToken, account.externalAccountId, {
      sku: d.sku,
      title: d.title,
      description: d.description,
      priceMinor: d.priceMinor,
      quantity: d.quantity,
      photoUrls: d.photoUrls,
      taxonomyId,
      whoMade,
      whenMade,
      isSupply,
      processing: dispatch.processing,
      ...(d.brand ? { tags: [d.brand.slice(0, 20)] } : {}),
    });
    if (res.kind !== "ok") return res;
    return {
      kind: "ok",
      value: { externalListingId: res.value.listingId, externalIds: { listingId: res.value.listingId, sku: d.sku } },
    };
  }

  updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult> {
    const parsed = ListingChangesSchema.safeParse(changes);
    if (!parsed.success) {
      return Promise.resolve({
        kind: "terminal",
        code: "etsy.changes.shape",
        messageForSeller: "The listing changes were not understood.",
      });
    }
    const c = parsed.data;
    return listings.updateListing(this.cfg, account.credentials.accessToken, account.externalAccountId, idOf(listing), {
      ...(c.title ? { title: c.title } : {}),
      ...(c.description ? { description: c.description } : {}),
      ...(c.priceMinor !== undefined ? { priceMinor: c.priceMinor } : {}),
      ...(c.photoUrls ? { photoUrls: c.photoUrls } : {}),
    });
  }

  async snapshotListing(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ available: number; priceMinor: number; title: string; status: "active" | "ended" }>> {
    const r = await listings.getListing(this.cfg, account.credentials.accessToken, idOf(listing));
    if (r.kind === "terminal" && r.code === "etsy.not_found") {
      return { kind: "ok", value: { available: 0, priceMinor: 0, title: "", status: "ended" } };
    }
    if (r.kind !== "ok") return r;
    const s = r.value;
    const ended = s.state === "removed" || s.state === "expired" || s.state === "inactive";
    return {
      kind: "ok",
      value: { available: s.available, priceMinor: s.priceMinor, title: s.title, status: ended ? "ended" : "active" },
    };
  }

  delist(account: AccountContext, listing: ListingRef): Promise<PushResult> {
    return listings.deactivate(this.cfg, account.credentials.accessToken, account.externalAccountId, idOf(listing));
  }

  async verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification> {
    return verify(this.cfg, request);
  }

  /** Etsy webhooks name the receipt but carry no lines; the ingest job fetches it with pullOrder. */
  async parseInbound(): Promise<readonly NormalisedInbound[]> {
    return [];
  }

  /**
   * Etsy refuses a listing without a delivery profile, and a new shop has none. Asked before
   * publishing, so the seller sets it up first instead of meeting the refusal after.
   */
  async listingRestriction(
    account: AccountContext,
  ): Promise<PushResult<{ message: string; action?: { label: string; url: string }; badge?: string } | null>> {
    const r = await this.shopReadiness(account);
    if (r.kind !== "ok") return { kind: "ok", value: null };
    const missing = r.value.filter((i) => !i.ok);
    const first = missing[0];
    if (!first) return { kind: "ok", value: null };
    if (missing.length === 1) {
      return {
        kind: "ok",
        value: {
          message: first.message ?? `${first.label} is missing.`,
          ...(first.action ? { action: first.action } : {}),
          badge: `Needs ${first.label.toLowerCase()}`,
        },
      };
    }
    return {
      kind: "ok",
      value: {
        message: `Etsy needs ${missing.length} things set up on your shop before it accepts a listing: ${missing
          .map((m, i) => `${i + 1}. ${m.message ?? m.label}`)
          .join(" ")} Then come back and publish.`,
        ...(first.action ? { action: first.action } : {}),
        badge: "Needs shop setup",
      },
    };
  }

  /**
   * What Etsy refuses a first listing without, every one of them found on a brand-new shop
   * (20 Oct 2026): a delivery profile, a return policy ("/return/policy cannot be null") and a
   * processing profile ("readiness_state_id is required"), which Mastore makes itself when allowed.
   */
  async shopReadiness(account: AccountContext): Promise<PushResult<readonly ReadinessItem[]>> {
    const shopId = account.externalAccountId;
    if (!shopId) return { kind: "ok", value: [] };
    const token = account.credentials.accessToken;
    const [delivery, returns, processing] = await Promise.all([
      listings.firstShippingProfile(this.cfg, token, shopId),
      listings.firstReturnPolicy(this.cfg, token, shopId),
      listings.processingProfileCount(this.cfg, token, shopId),
    ]);
    if (delivery.kind !== "ok") return delivery as PushResult<never>;
    if (returns.kind !== "ok") return returns as PushResult<never>;
    const canMakeProcessing = account.credentials.scopes.includes("shops_w");
    const items: ReadinessItem[] = [
      {
        key: "delivery_profile",
        label: "Delivery profile",
        ok: delivery.value !== null,
        message:
          "A delivery profile: where you post from, how long delivery takes and what it costs. On Etsy: Settings, Delivery settings, Delivery profiles, Create profile.",
        action: {
          label: "Create a delivery profile on Etsy",
          url: "https://www.etsy.com/your/shops/me/tools/shipping-profiles",
        },
      },
      {
        key: "return_policy",
        label: "Return policy",
        ok: returns.value !== null,
        message:
          "A return and exchange policy. On Etsy: Settings, Policy settings, Return and exchange policies; the simple policy is fine.",
        action: { label: "Open Etsy Shop Manager", url: "https://www.etsy.com/your/shops/me/dashboard" },
      },
      {
        key: "processing_profile",
        label: "Processing profile",
        ok: canMakeProcessing || (processing.kind === "ok" && processing.value > 0),
        message:
          "A processing profile: how soon you dispatch. On Etsy: Settings, Delivery settings, Your processing profiles, Create new.",
        action: {
          label: "Create a processing profile on Etsy",
          url: "https://www.etsy.com/your/shops/me/tools/shipping-profiles",
        },
      },
    ];
    return { kind: "ok", value: items };
  }

  pullOrder(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>> {
    return orders.getReceipt(this.cfg, account.credentials.accessToken, account.externalAccountId, orderId);
  }

  pullOrders(account: AccountContext, sinceIso: string, cursor?: string): Promise<PushResult<Page<NormalisedInbound>>> {
    return orders.pullReceipts(this.cfg, account.credentials.accessToken, account.externalAccountId, sinceIso, cursor);
  }

  async pullListingQuantities(
    account: AccountContext,
    refs: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>> {
    const out = new Map<string, number>();
    const r = await listings.getListingsBatch(this.cfg, account.credentials.accessToken, refs.map(idOf));
    if (r.kind !== "ok") return r;
    for (const ref of refs) {
      // Left out of Etsy's answer: the listing is gone, as a 404 on a single read would say.
      out.set(ref.externalListingId, r.value.get(idOf(ref))?.available ?? 0);
    }
    return { kind: "ok", value: out };
  }
}
