import { plainMarketplaceMessage } from "@/domain/channels/messages";
/**
 * How a product and its listings are described to the seller: the Products list's stock pill, the
 * "Listed on" badge, why a listing failed, what may be done to it, and what a marketplace that is
 * still checking a new listing means. The web pages and the phone app both use these, so they can
 * never word the same listing differently.
 */

export type StatusTone = "neutral" | "ok" | "warn" | "bad" | "orange" | "muted";

/** The Products list's stock pill. Low stock is 3 or fewer of a stocked item; a one-off with 1 is simply in stock. */
export function stockStatus(onHand: number, itemType: string): { label: string; tone: StatusTone } {
  if (onHand <= 0) return { label: itemType === "unique" ? "Sold" : "Out of stock", tone: "bad" };
  if (itemType === "stocked" && onHand <= 3) return { label: "Low stock", tone: "warn" };
  return { label: "In stock", tone: "ok" };
}

/** A listing's state on a marketplace, in plain words (the Products list's chip). */
export function listingStatusWords(managed: boolean, status: string): string {
  if (!managed) return "not kept in sync by Mastore";
  switch (status) {
    case "active":
      return "live and in sync";
    case "error":
      return "has a problem, open the product to see it";
    case "ended":
      return "ended";
    case "pending":
      return "being listed";
    case "draft":
      return "not listed yet";
    default:
      return "not kept in sync by Mastore";
  }
}

/** The colour of a listing's dot on the Products list. */
export function listingDot(managed: boolean, status: string): "ok" | "bad" | "warn" | "muted" {
  if (!managed) return "muted";
  if (status === "active") return "ok";
  if (status === "error") return "bad";
  return "warn";
}

export const LISTING_LABEL: Record<string, string> = {
  pending: "Publishing…",
  active: "Live",
  ended: "Ended",
  error: "Failed",
  draft: "Draft",
  unmanaged: "Not synced by Mastore",
};

/** What a marketplace said about a listing after Mastore sent it (channel_payload.review). */
export interface ListingReview {
  state?: string;
  message?: string;
  badge?: string;
  action?: { label: string; url: string };
  checked_at?: string;
}

/** The "Listed on" badge. */
export function listingBadge(
  l: { managed: boolean; status: string; review?: ListingReview | null | undefined },
  shopLabel: string,
): { label: string; tone: StatusTone } {
  if (l.status === "active" && l.review?.state === "processing")
    return { label: `Waiting for ${shopLabel}`, tone: "orange" };
  if (l.status === "active" && l.review?.state === "problem") {
    return { label: l.review.badge ?? (l.review.action ? "Needs approval" : "Hidden from buyers"), tone: "warn" };
  }
  if (!l.managed) return { label: "Not synced by Mastore", tone: "muted" };
  return {
    label: LISTING_LABEL[l.status] ?? l.status,
    tone: l.status === "active" ? "ok" : l.status === "error" ? "bad" : "neutral",
  };
}

/** The marketplace's reason for a failed listing, as stored by the push queue. */
export function failureReason(e: unknown): string | null {
  if (!e || typeof e !== "object") return null;
  const r = e as { messageForSeller?: unknown; message?: unknown };
  const m =
    typeof r.messageForSeller === "string" ? r.messageForSeller : typeof r.message === "string" ? r.message : null;
  return m?.trim() ? plainMarketplaceMessage(m.trim()) : null;
}

interface ListingState {
  managed: boolean;
  status: string;
  external_listing_id: string | null;
}

/** On "Listed on": Mastore's listings, plus ones already on a marketplace that it does not sync yet. */
export function isShownOnProduct(l: ListingState): boolean {
  return (l.managed && ["active", "pending", "error"].includes(l.status)) || (!l.managed && l.status === "active");
}

/** Accepted by the marketplace and live (not still being created). */
export function isLive(l: ListingState): boolean {
  return l.status === "active" && !(l.external_listing_id ?? "").startsWith("pending:");
}

/** "End on X" is offered: a listing Mastore syncs that exists on the marketplace. */
export function canEnd(l: ListingState): boolean {
  return l.managed && (isLive(l) || (l.status === "error" && !(l.external_listing_id ?? "").startsWith("pending:")));
}

/**
 * Each marketplace's own check of a new listing: what is normal, and when waiting stops being normal.
 * Amazon took 75 minutes for a first new-condition offer on 20 Oct 2026 and shows no progress while it works.
 */
const WAIT: Record<string, { normal: string; stuckAfterHours: number }> = {
  Amazon: { normal: "A new Amazon listing can take an hour or two before buyers can buy it", stuckAfterHours: 3 },
  "TikTok Shop": {
    normal: "TikTok usually reviews a new product within a few hours, sometimes up to a day",
    stuckAfterHours: 48,
  },
};

function at(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
  });
}

/**
 * A listing the marketplace accepted but has not opened to buyers yet: when it was accepted and what
 * is normal, or, past that, that it is stuck and what the marketplace's support needs to find it.
 */
export function marketplaceWaiting(
  label: string,
  since: string | undefined,
  reference: string | undefined,
  now: number = Date.now(),
): { stuck: boolean; text: string } {
  const w = WAIT[label] ?? {
    normal: `${label} checks every new listing before buyers can see it`,
    stuckAfterHours: 24,
  };
  const hours = since ? (now - new Date(since).getTime()) / 3_600_000 : 0;
  if (since && hours >= w.stuckAfterHours) {
    return {
      stuck: true,
      text: `${label} accepted this on ${at(since)} but has not opened it to buyers, and has not said why. Ask ${label}'s seller support${reference ? ` with ${reference}` : ""}, accepted ${at(since)}.`,
    };
  }
  return {
    stuck: false,
    text: `${since ? `${label} accepted this on ${at(since)}. ` : ""}${w.normal}, and ${label} shows no progress meanwhile. Mastore checks every 2 minutes and this page updates by itself the moment buyers can buy it.`,
  };
}
