/**
 * The phone app's API (/api/app/v1), as types the server and the app both import, so they cannot
 * disagree. Types only: no imports from app, db, jobs or connectors (the app bundles this file).
 * A change that breaks an older app build needs a new version path, not an edit here.
 */
import type { StatusTone } from "../domain/listings/status";
import type { Feature } from "../domain/plans";

export type { StatusTone };

export type AppErrorCode =
  | "unauthenticated"
  | "no_workspace"
  | "locked"
  | "owner_only"
  | "not_found"
  | "invalid"
  /** Mastore couldn't check the sign-in just now. Not a sign-out: the app keeps the session and retries. */
  | "unavailable"
  | "server";

export interface AppErrorBody {
  error: { code: AppErrorCode; message: string };
}

export interface SessionResponse {
  user: { id: string; email: string | null };
  workspace: { id: string; name: string };
  role: "owner" | "member";
  /** The workspace can't be used in the app right now. The app shows a neutral screen and nothing else. */
  locked: boolean;
  /** What to show. Never a plan name or price (store rules). */
  features: readonly Feature[];
  workspaces: readonly { id: string; name: string }[];
  /** For a member: the owner's email, so "ask the owner" can say who. Null for the owner. Missing in an older cached session. */
  ownerEmail?: string | null;
}

/**
 * Who a member should ask, named when known: "the workspace owner, sam@shop.co.uk,". Shared by the
 * web and the app so the wording never drifts. Reads on inside a sentence ("Ask … to reconnect it").
 */
export function theOwner(email: string | null | undefined): string {
  return email ? `the workspace owner, ${email},` : "the workspace owner";
}

/** The app sends the workspace it last chose here. It only picks among the user's own. */
export const WORKSPACE_HEADER = "x-mastore-workspace";

/** One line of the activity feed, as the web's ActivityList shows it. */
export interface ActivityItem {
  id: string;
  level: "info" | "warn" | "error";
  message: string;
  /** UK time, formatted on the server exactly as the web shows it ("12 Oct, 15:35"). */
  when: string;
  /** The product the line is about: the line opens it. */
  productId: string | null;
  /** Who did it, with a team. */
  by: string | null;
}

/** Home: the web Dashboard (/app), feature for feature. */
export interface HomeResponse {
  stats: {
    marketplaces: number;
    listingsSynced: number;
    importedToCheck: number;
    updatesWaiting: number;
    needsAttention: number;
    problems: number;
    returnsToDecide: number;
  };
  /** Orders the buyer asked to cancel that the marketplace has not confirmed yet. */
  cancelRequests: CancelRequest[];
  /** Connected marketplaces failing a check, as Marketplaces words them. Missing from an older server. */
  trouble?: MarketplaceTrouble[];
  activity: ActivityItem[];
}

/** A connected marketplace failing a health check: "Can't read your orders: …" lines. */
export interface MarketplaceTrouble {
  accountId: string;
  channelName: string;
  lines: string[];
}

/** A listing as the Products list shows it: a chip with a dot, and whether a swipe can end it. */
export interface ProductRowListing {
  id: string;
  channel: string;
  channelName: string;
  /** "live and in sync", "ended", … (the web chip's hover text). */
  words: string;
  dot: "ok" | "bad" | "warn" | "muted";
  canEnd: boolean;
}

export interface ProductRow {
  id: string;
  title: string;
  sku: string | null;
  onHand: number;
  priceMinor: number;
  /** The first photo's URL, or null. */
  photo: string | null;
  stock: { label: string; tone: StatusTone };
  listings: ProductRowListing[];
}

/** Products: the web's /app/catalogue. Search, stock filter, marketplace filter, loaded as it scrolls. */
export interface ProductsResponse {
  /** Products matching the search and filters, not just the ones loaded. */
  total: number;
  items: ProductRow[];
  /** Where the next batch starts, or null at the end. */
  next: number | null;
  /** Connected marketplaces, for the marketplace filter. */
  accounts: { id: string; channel: string; channelName: string; name: string }[];
  /** Imported listings waiting for the quick check (the web's prompt above the list). */
  importedToCheck: number;
}

/** Products removed in the last 30 days, with Restore (the web's Products › Removed). */
export interface RemovedResponse {
  items: { id: string; title: string; sku: string | null; removed: string }[];
}

/** One marketplace on the product's "Listed on", with everything the web shows and offers for it. */
export interface ListedOn {
  id: string;
  accountId: string;
  channel: string;
  channelName: string;
  accountName: string;
  managed: boolean;
  status: string;
  badge: { label: string; tone: StatusTone };
  priceMinor: number | null;
  /** What the marketplace is showing, when live and synced and nothing is held back. */
  shows: number | null;
  /** "Shows 2: 1 held back on Amazon so the last unit can't sell twice." */
  holdBack: string | null;
  /** For a failed listing: the marketplace's reason, in its words or Mastore's. */
  failure: string | null;
  /** Listed before Mastore and not synced: offer Start syncing. */
  notSynced: string | null;
  /** The marketplace accepted it but has a problem buyers can't see past. */
  problem: { message: string; action: { label: string; url: string } | null } | null;
  /** The marketplace is still checking it. Stuck ones come as `problem` instead. */
  waiting: string | null;
  /** This marketplace's own title, when it keeps one. */
  ownTitle: string | null;
  /** The title the marketplace has now (what "Change price or title" starts from). */
  title: string | null;
  /** Fields this marketplace keeps as its own, each with "Use the product's …". */
  own: ("title" | "price" | "description")[];
  /** Can set its own price (and title, unless `titleFixed`). */
  canChangeOwn: boolean;
  /** Amazon titles belong to Amazon's catalogue: price only. */
  titleFixed: boolean;
  canEnd: boolean;
  canRetry: boolean;
}

/** One product: the web's /app/catalogue/[id], minus Sell on and Edit (stage 3). */
export interface ProductResponse {
  id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  /** What the ISBN lookup found: "Allah & Me by …". */
  barcodeFound: string | null;
  description: string;
  brand: string | null;
  /** In words: "used very good". */
  condition: string | null;
  itemType: "unique" | "stocked";
  itemTypeLabel: string;
  itemTypeHelp: string;
  /** "12/10/2026", as the web shows it. */
  added: string;
  onHand: number;
  priceMinor: number;
  costMinor: number | null;
  photos: string[];
  listedOn: ListedOn[];
  /** A listing is still being published: the screen keeps checking until it settles. */
  publishing: boolean;
}

/** What an action did, in the seller's words. */
export interface ActionResponse {
  notice: string;
}

/** The web's condition list, in its words (src/app/app/catalogue/new/page.tsx). */
export const CONDITION_LABEL = {
  new: "New",
  new_other: "New, other",
  refurbished: "Refurbished",
  used_like_new: "Used, like new",
  used_very_good: "Used, very good",
  used_good: "Used, good",
  used_acceptable: "Used, acceptable",
  for_parts: "For parts",
} as const;
export type Condition = keyof typeof CONDITION_LABEL;

/** The product form's fields, as the web's New product form. Money in pence. */
export interface ProductFields {
  title: string;
  description: string;
  priceMinor: number;
  condition: Condition;
  brand: string;
  colour: string;
  size: string;
  material: string;
  costMinor: number | null;
  barcode: string;
  /** Public photo URLs in order; the first is the main photo. */
  photos: string[];
}

/** POST products. */
export interface CreateProductRequest extends ProductFields {
  quantity: number;
  /** Left empty, Mastore makes one. */
  sku: string;
}

/** GET products/[id]/edit: the form's current values and where changes can go. */
export interface EditProductResponse {
  id: string;
  fields: ProductFields;
  itemType: "unique" | "stocked";
  onHand: number;
  /** What the barcode lookup found: "Found: … by …". */
  barcodeFound: string | null;
  /** Live listings, for "Send these changes to". */
  listings: { id: string; channelName: string; accountName: string; keepsOwn: ("title" | "price" | "description")[] }[];
}

/** POST products/[id]/update. Only changed fields are sent; `sendTo` null means every listing. */
export interface UpdateProductRequest {
  fields: Partial<ProductFields>;
  itemType?: "unique" | "stocked";
  sendTo: string[] | null;
}

/** GET lookup?code=…: the phone's scan. */
export type LookupResponse =
  | { kind: "product"; productId: string; title: string }
  | {
      kind: "new";
      barcode: string;
      /** A book found from its ISBN through a connected shop, or null. */
      book: { title?: string; author?: string; language?: string } | null;
      /** True when no connected shop can look books up, so nothing was tried. */
      couldNotLook: boolean;
    };

/** One requirement a marketplace has for a product in this category. */
export interface SellOnRequirement {
  name: string;
  label: string;
  required: boolean;
  /** Only these values are accepted (a picker); otherwise the values are suggestions. */
  selectionOnly: boolean;
  values: string[];
  valueLabels: string[];
}

/** One connected shop under "Sell on", as the web's row shows it. */
export interface SellOnPlan {
  accountId: string;
  label: string;
  accountName: string;
  /** "Category", or "Amazon product" (Amazon lists against its catalogue). */
  categoryLabel: string;
  category: { id: string; name: string } | null;
  /** False for a seller's own website (Wix, Shopify, WooCommerce): no marketplace category to choose. */
  needsCategory: boolean;
  suggestions: { id: string; name: string }[];
  canSearch: boolean;
  requirements: SellOnRequirement[];
  values: Record<string, string>;
  /** Where each filled value came from: saved, product, title, shop_default, not_applicable. */
  sources: Record<string, string>;
  missing: string[];
  problems: string[];
  blocker: { message: string; action: { label: string; url: string } | null } | null;
  badge: { label: string; tone: StatusTone };
  selectable: boolean;
  /** Ticked when the sheet opens: every ready shop. */
  ready: boolean;
  /** Why there is nothing to do here, when there isn't ("Already listed on eBay. Use Try again…"). */
  note: string | null;
  /** Live or publishing: shown, nothing to fill in. */
  done: boolean;
  priceMinor: number;
  /** Shown unless it is "Same as your product price". */
  priceRule: string;
  listingError: string | null;
}

export interface SellOnResponse {
  plans: SellOnPlan[];
  /** With nothing connected: the owner is told to connect one, a member who can. */
  isOwner: boolean;
}

/** The seller's category and answers for one shop. */
export interface SellOnAnswers {
  category?: { id: string; name: string };
  values: Record<string, string>;
}

/** POST products/[id]/publish. `intent` as the web: publish, save the answers, or re-plan after a category change. */
export interface PublishRequest {
  intent: "publish" | "save" | "replan";
  publish: string[];
  answers: Record<string, SellOnAnswers>;
}

export interface PublishResponse {
  notice: string;
  /** How many shops it went to now. */
  sent: number;
  /** False when some ticked shops were not ready (the web shows it as an error). */
  ok: boolean;
}

/** GET categories?account=…&q=… */
export interface CategoriesResponse {
  results: { id: string; name: string }[];
}

/** Publish many: each product against each shop. */
export interface PublishManyResponse {
  accounts: { id: string; label: string; accountName: string }[];
  products: {
    id: string;
    title: string;
    cells: { accountId: string; text: string; canPublish: boolean }[];
  }[];
}

export interface PublishManyRequest {
  pairs: { productId: string; accountId: string }[];
}

/** A buyer's request to cancel that the marketplace has not confirmed yet. */
export interface CancelRequest {
  channel: string;
  channelName: string;
  orderId: string;
  /** The order line, for "I've dealt with it" (POST cancel-requests/settle). */
  line: string;
  title: string | null;
}

/** Orders: the web's Sales page (figures only where the workspace has them), cancel requests, and the way to Updates and Returns. */
export interface OrdersResponse {
  cancelRequests: CancelRequest[];
  /** Null where the workspace doesn't have the Sales figures: the tab shows nothing about why. */
  sales: {
    days: 7 | 30 | 90;
    tiles: { label: string; value: string; change: { text: string; up: boolean } | null; hint: string | null }[];
    daily: { day: string; label: string; revenueMinor: number; revenue: string; units: number }[];
    peak: string;
    byMarketplace: {
      channel: string;
      channelName: string;
      revenue: string;
      share: number;
      orders: number;
      units: number;
    }[];
    best: string | null;
    bestSellers: { productId: string | null; title: string; units: number; revenue: string }[];
  } | null;
  returnsToDecide: number;
  needsAttention: number;
  problems: number;
}

/** One problem on Updates, worded as the web words it. */
export interface ProblemItem {
  id: string;
  title: string;
  body: string;
  severe: boolean;
  when: string;
  /** "happened 3 times, last at 12 Oct, 15:35". */
  repeats: string | null;
  /** Where the fix is: a product, the products list, or a step the app can't do yet (said in `note`). */
  open:
    | { kind: "product"; productId: string; label: string }
    | { kind: "products"; label: string }
    | { kind: "marketplaces"; label: string }
    | { kind: "importCheck"; label: string }
    | null;
  /** A second way to close it: disconnecting a marketplace the seller no longer sells on. Owner only. */
  alternative: { kind: "disconnect"; accountId: string; label: string } | null;
  note: string | null;
  dismissible: boolean;
}

export interface UpdatesResponse {
  /** As Home's: connected marketplaces failing a check. Missing from an older server. */
  trouble?: MarketplaceTrouble[];
  problems: ProblemItem[];
  stopped: {
    id: string;
    when: string;
    channelName: string;
    listing: string;
    productId: string | null;
    change: string;
    why: string;
  }[];
  recent: {
    id: string;
    when: string;
    channelName: string;
    listing: string;
    change: string;
    status: { label: string; tone: StatusTone };
    /** "Tried 2 times, trying again at 15:40", or a stopped update's reason. */
    detail: string | null;
    failed: boolean;
  }[];
}

export interface ActivityResponse {
  items: ActivityItem[];
  next: number | null;
}

export interface ReturnsResponse {
  pending: ReturnItem[];
  decided: (ReturnItem & { outcome: string })[];
}

export interface ReturnItem {
  id: string;
  title: string;
  /** "eBay · order 12-3456 · ×1 · 12 Oct, 15:35 · Not as described" */
  line: string;
  /** The product was removed in Mastore: it can't go back on sale until restored. */
  removed: boolean;
}

/** One connected marketplace, as the web's Marketplaces row shows it. */
export interface MarketplaceAccount {
  id: string;
  channel: string;
  channelName: string;
  name: string;
  status: { label: string; tone: StatusTone };
  /** The marketplace stopped accepting Mastore's sign-in: Reconnect (owner) or ask the owner. */
  reconnect: boolean;
  /** Shopify and WooCommerce: Reconnect asks for the store's address again, filled in with this one. */
  shopAddress: (ShopAddressAsk & { value: string }) | null;
  syncOn: boolean;
  /** "Can't read your orders: …" for each failed check. */
  problems: string[];
  /** What the marketplace needs before the first listing, with a link to do it there. */
  readiness: { label: string; message: string | null; action: { label: string; url: string } | null }[];
  /** "All checks passed · …" or when it is checked next. */
  health: string | null;
  importText: string;
  importedBefore: boolean;
  ordersChecked: string;
  lastSent: string;
}

export interface MarketplacesResponse {
  isOwner: boolean;
  accounts: MarketplaceAccount[];
  importedToCheck: number;
  /** Marketplaces the owner can connect from here; empty for a member. */
  connect: { channel: string; channelName: string; available: boolean; shopAddress: ShopAddressAsk | null }[];
}

/**
 * Shopify and WooCommerce: the store's own address, asked before its sign-in, in the web's words
 * (src/lib/launch.ts SHOP_ADDRESS). Sent with the connect request; the server checks it.
 */
export interface ShopAddressAsk {
  title: string;
  description: string;
  label: string;
  placeholder: string;
  hint: string;
}

/** A shop setting, as the web's form asks it (src/lib/shop-settings.ts). */
export interface ShopSettingField {
  name: string;
  label: string;
  kind: "select" | "text" | "decimal" | "number";
  options?: readonly (readonly [string, string])[];
  value: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
}

export interface ShopSettingsResponse {
  id: string;
  channelName: string;
  name: string;
  sections: { intro?: string; fields: ShopSettingField[]; outro?: string }[];
  /** eBay only: instant updates, in words. Turning them on is done with eBay on mastorehq.com. */
  instantUpdates: string | null;
}

/** The import check: listings on several marketplaces that look like the same item. */
export interface ImportCheckResponse {
  waiting: number;
  marketplaces: readonly string[];
  groups: {
    reason: "sku" | "barcode" | "title";
    strong: boolean;
    suggestedStock: number;
    products: {
      productId: string;
      title: string;
      photo: string | null;
      sku: string | null;
      barcode: string | null;
      onHand: number;
      listings: { marketplace: string; shop: string; price: string; quantity: number | null }[];
    }[];
  }[];
  /** Shops whose sync is off: their stock is not updated. */
  syncOff: string[];
  /** Connected shops: with none, there is nothing to check yet. */
  connected: number;
}

export interface ImportDecision {
  productIds: string[];
  merge: boolean;
  stock: number | null;
}

/** Team: the web's /app/team. Seats are plain counts; nothing names a plan. */
export interface TeamResponse {
  isOwner: boolean;
  workspaceName: string;
  /** Inviting is open to this workspace (its owner sees the invite form). */
  canInvite: boolean;
  /** "4 of 5 logins used", with invites waiting. Null when inviting isn't open. */
  seats: { used: number; total: number } | null;
  members: { userId: string; email: string | null; owner: boolean; you: boolean }[];
  /** Waiting invites (owner only). */
  invites: { id: string; email: string; invited: string; until: string }[];
}

/** Account: the web's /app/account, without anything about subscriptions. */
export interface AccountResponse {
  email: string | null;
  workspaceName: string;
  isOwner: boolean;
  weeklyEmail: boolean;
  /** When a requested closure takes effect, "22 November 2026", or null. */
  closesOn: string | null;
  closureDays: number;
  /** Who a member asks to be invited again. */
  ownerEmail: string | null;
}

/** More › Notifications: each kind on or off, and quiet hours (UK time). */
export interface NotificationSettings {
  kinds: { kind: string; title: string; hint: string; on: boolean; throughQuiet: boolean }[];
  quiet: boolean;
  quietStart: number;
  quietEnd: number;
}
