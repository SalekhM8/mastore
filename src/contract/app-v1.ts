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
  cancelRequests: { channel: string; channelName: string; orderId: string; title: string | null }[];
  activity: ActivityItem[];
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
