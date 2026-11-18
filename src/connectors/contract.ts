import type { Requirement, SharedDetails } from "@/domain/catalogue/requirements";
import type {
  Channel,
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

/** A marketplace category, with its full path for display. */
export interface CategoryOption {
  readonly id: string;
  readonly name: string;
  /**
   * False when the channel is not sure this is the item's category: the seller is asked to pick
   * rather than it being chosen for them. Absent means sure (the channel's own suggestion service).
   */
  readonly confident?: boolean;
}

/** The credentials and identity a connector needs for one call. Never persisted by the connector. */
export interface AccountContext {
  readonly workspaceId: WorkspaceId;
  readonly channelAccountId: string;
  readonly externalAccountId: string;
  readonly marketplace: string;
  readonly credentials: CredentialBundle;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface ListingRef {
  readonly channelListingId: string;
  readonly externalListingId: string;
  readonly externalIds: Readonly<Record<string, string>>;
  readonly listingModel?: "inventory" | "trading";
}

export interface RawWebhookRequest {
  readonly headers: Readonly<Record<string, string>>;
  readonly rawBody: string;
  readonly url: string;
}

export interface WebhookVerification {
  readonly valid: boolean;
  readonly externalEventId: string;
  readonly topic: string;
  /** The seller account the event belongs to, when the payload identifies it. Without it the
   *  ingest job cannot route the event and marks the receipt unmatched; the order poll picks it up. */
  readonly externalAccountId?: string;
  /** The order the event is about, when the payload names one but carries no line items. The
   *  ingest job then fetches that order with `pullOrder` instead of polling everything. */
  readonly externalOrderId?: string;
  /** Some channels need a synchronous challenge reply (eBay). */
  readonly challengeResponse?: { status: number; body: string; contentType: string };
}

/**
 * Every channel implements exactly this. A connector never touches the ledger, the database,
 * or another connector. It translates. See docs/engineering-standards.md section 3.
 */
/**
 * A marketplace's own check of a new listing, where it has one (Amazon processes every offer before
 * buyers can see it). "processing" until it decides; "problem" carries the marketplace's reason.
 */
export interface ListingReview {
  readonly state: "processing" | "live" | "problem";
  readonly message?: string;
  /** The status pill's words when "Hidden from buyers" is not the right ones (TikTok: "Rejected by TikTok"). */
  readonly badge?: string;
  /** Where the seller fixes the problem, when it is fixed on the marketplace (Amazon brand approval). */
  readonly action?: SellerAction;
}

/** One thing a marketplace needs set up on the shop, and whether it is. */
export interface ReadinessItem {
  readonly key: string;
  /** What it is, e.g. "Delivery profile". */
  readonly label: string;
  readonly ok: boolean;
  /** When missing: why the marketplace needs it and what to do, in plain words. */
  readonly message?: string;
  readonly action?: SellerAction;
}

/** A link to the one place a seller resolves something only the marketplace can resolve. */
export interface SellerAction {
  readonly label: string;
  readonly url: string;
}

export interface ListingSnapshotValue {
  available: number;
  priceMinor: number;
  title: string;
  status: "active" | "ended";
  review?: ListingReview;
}

export interface ChannelConnector {
  readonly channel: Channel;
  capabilities(): ChannelCapabilities;

  /** `shop` is the seller's own store address, for channels where every seller has one (see `shopAddress`). */
  buildAuthorizeUrl(input: { workspaceId: WorkspaceId; state: string; redirectUri: string; shop?: string }): URL | null;
  /**
   * Channels where each seller has their own address (Shopify's myshopify.com domain, a WooCommerce
   * site's URL): the address in its one accepted form, or null when it is not one. The connect start
   * asks the seller for it, binds it into the signed state and hands it to `buildAuthorizeUrl`.
   */
  shopAddress?(raw: string): string | null;
  /** `params` is every query parameter the channel sent to the callback; Amazon puts the seller id there. */
  exchangeAuthCode(input: {
    code: string;
    redirectUri: string;
    params?: Readonly<Record<string, string>>;
  }): Promise<PushResult<CredentialBundle>>;
  refreshCredentials(bundle: CredentialBundle): Promise<PushResult<CredentialBundle>>;
  /** Who do these credentials belong to? Used once at connect time to key the channel account. */
  identify(
    bundle: CredentialBundle,
  ): Promise<PushResult<{ externalAccountId: string; displayName: string; marketplace: string }>>;
  healthCheck(account: AccountContext): Promise<HealthReport>;

  listRemoteListings(account: AccountContext, cursor?: string): Promise<PushResult<Page<RemoteListing>>>;

  pushStock(account: AccountContext, listing: ListingRef, quantity: number): Promise<PushResult>;
  pushPrice(account: AccountContext, listing: ListingRef, priceMinor: number): Promise<PushResult>;
  createListing(account: AccountContext, payload: unknown): Promise<PushResult<RemoteListingRef>>;
  updateListing(account: AccountContext, listing: ListingRef, changes: unknown): Promise<PushResult>;
  delist(account: AccountContext, listing: ListingRef): Promise<PushResult>;

  verifyWebhook(request: RawWebhookRequest): Promise<WebhookVerification>;
  /** Read one listing's live quantity, price and status. Used after a channel says a listing changed. */
  snapshotListing?(account: AccountContext, listing: ListingRef): Promise<PushResult<ListingSnapshotValue>>;
  /**
   * Categories for a product, best first. Channels with a suggestion service use it; others match
   * the text against their category tree. `searchCategories` backs the seller's "change" picker.
   */
  suggestCategories?(account: AccountContext, product: SharedDetails): Promise<PushResult<readonly CategoryOption[]>>;
  searchCategories?(account: AccountContext, query: string): Promise<PushResult<readonly CategoryOption[]>>;
  /** What a category requires beyond the shared product fields (eBay item specifics and the like). */
  categoryRequirements?(account: AccountContext, categoryId: string): Promise<PushResult<readonly Requirement[]>>;
  /**
   * Whether this seller may list this item at all (Amazon gates brands and categories per account).
   * Null means nothing stops it. Asked before publishing, so the seller never publishes into a wall.
   */
  listingRestriction?(
    account: AccountContext,
    item: { categoryId: string; condition?: string },
  ): Promise<PushResult<{ message: string; action?: SellerAction; badge?: string } | null>>;
  /**
   * Everything the marketplace needs set up on the seller's shop before it accepts a first listing
   * (Etsy: delivery profile, return policy, processing profile). All of it at once, so the seller
   * fixes it in one go rather than meeting one refusal per publish.
   */
  shopReadiness?(account: AccountContext): Promise<PushResult<readonly ReadinessItem[]>>;
  /** The book record behind an ISBN (title, author, language), so no marketplace asks the seller for them. */
  lookupBook?(
    account: AccountContext,
    isbn: string,
  ): Promise<PushResult<{ title?: string; author?: string; language?: string } | null>>;
  /** Channel questions that do not depend on the category (Etsy: who made it, when). */
  listingQuestions?(account: AccountContext): readonly Requirement[];
  /** One live listing by its marketplace id, to import a listing the channel just announced. */
  getRemoteListing?(account: AccountContext, externalListingId: string): Promise<PushResult<RemoteListing>>;
  /** Description, photos, brand and barcode of one listing, to complete a product imported from it. */
  getListingDetails?(
    account: AccountContext,
    listing: ListingRef,
  ): Promise<PushResult<{ description?: string; photoUrls: readonly string[]; brand?: string; barcode?: string }>>;
  /** Channels that push per-seller events only after being asked (eBay Platform Notifications). */
  subscribeSellerEvents?(account: AccountContext): Promise<PushResult>;
  /** Removes what `subscribeSellerEvents` set up on the seller's store, when the seller disconnects it. */
  unsubscribeSellerEvents?(account: AccountContext): Promise<PushResult>;
  parseInbound(payload: unknown, topic: string): Promise<readonly NormalisedInbound[]>;
  /** Turns a verified webhook body into the payload for parseInbound, when plain JSON.parse would lose data. */
  parseBody?(raw: string): unknown;
  /** One order by its marketplace id, for notifications that name an order without its lines. */
  pullOrder?(account: AccountContext, orderId: string): Promise<PushResult<readonly NormalisedInbound[]>>;
  pullOrders(account: AccountContext, sinceIso: string, cursor?: string): Promise<PushResult<Page<NormalisedInbound>>>;
  /** Buyer returns opened since a time, for channels that report them apart from orders (eBay Post-Order). */
  pullReturns?(account: AccountContext, sinceIso: string): Promise<PushResult<readonly NormalisedInbound[]>>;
  /**
   * Channels whose returns come as a report built over minutes (Amazon): request one, then collect it
   * on a later poll. "pending" means not ready yet; "failed" means request a new one.
   */
  requestReturnsReport?(account: AccountContext, sinceIso: string): Promise<PushResult<{ reportId: string }>>;
  collectReturnsReport?(
    account: AccountContext,
    reportId: string,
  ): Promise<
    PushResult<{ state: "pending" } | { state: "failed" } | { state: "done"; items: readonly NormalisedInbound[] }>
  >;
  pullListingQuantities(
    account: AccountContext,
    listings: readonly ListingRef[],
  ): Promise<PushResult<ReadonlyMap<string, number>>>;
}
