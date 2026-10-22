import type { StatusTone } from "./status";

/**
 * "Sell on": one row per connected shop for a product. What its badge says and whether it can be
 * ticked to publish. The web's Sell on and the phone app's both use this, so a shop is never
 * publishable in one and not the other.
 */

export interface SellOnRowState {
  label: string;
  listing: {
    status: string;
    externalId: string;
    managed?: boolean;
    review?: { state: "processing" | "problem"; badge?: string; action?: unknown };
  } | null;
  unavailable?: string | undefined;
  blocker?: { badge?: string; action?: unknown } | undefined;
  ready: boolean;
  missingCount: number;
  problemCount: number;
}

/** A listing already on the marketplace that Mastore does not keep in sync. */
export function isUnsynced(p: Pick<SellOnRowState, "listing">): boolean {
  return p.listing?.status === "active" && p.listing.managed === false;
}

export function sellOnBadge(p: SellOnRowState): { label: string; tone: StatusTone } {
  const l = p.listing;
  if (isUnsynced(p)) return { label: "Not synced by Mastore", tone: "muted" };
  if (l?.status === "active" && l.review?.state === "processing")
    return { label: `Waiting for ${p.label}`, tone: "orange" };
  if (l?.status === "active" && l.review?.state === "problem")
    return { label: l.review.badge ?? (l.review.action ? "Needs approval" : "Hidden from buyers"), tone: "warn" };
  if (l?.status === "active" && !l.externalId.startsWith("pending:")) return { label: "Live", tone: "ok" };
  if (l?.status === "pending") return { label: "Publishing…", tone: "orange" };
  if (l?.status === "error") return { label: "Failed", tone: "bad" };
  if (p.unavailable) return { label: "Coming next", tone: "muted" };
  if (p.blocker)
    return { label: p.blocker.badge ?? (p.blocker.action ? "Needs approval" : "Not allowed"), tone: "warn" };
  if (p.ready) return { label: "Ready", tone: "ok" };
  const n = p.missingCount + p.problemCount;
  return { label: `Needs ${n} thing${n === 1 ? "" : "s"}`, tone: "warn" };
}

/** Where the row stands: live or publishing (nothing to do here), failed on the marketplace, or selectable. */
export function sellOnRow(p: SellOnRowState): {
  live: boolean;
  pending: boolean;
  /** A failed update on a listing the marketplace has: retried under Listed on, never published twice. */
  failedLive: boolean;
  selectable: boolean;
} {
  const live = p.listing?.status === "active" && !p.listing.externalId.startsWith("pending:");
  const pending = p.listing?.status === "pending";
  const failedLive = p.listing?.status === "error" && !p.listing.externalId.startsWith("pending:");
  return { live, pending, failedLive, selectable: !p.unavailable && !live && !pending && !p.blocker && !failedLive };
}

/** How each source of a filled value is labelled, in the order they are shown. */
export const SOURCE_LABEL: readonly (readonly [string, string])[] = [
  ["saved", "Your answers"],
  ["product", "From your product"],
  ["shop_default", "From your shop settings"],
  ["title", "Suggested from the title, check it"],
  ["not_applicable", "Marked as not applicable"],
];

/** The publish result in the seller's words, as the web shows it. */
export function publishNotice(r: { sent: readonly string[]; blocked: readonly string[] }): {
  text: string;
  ok: boolean;
} {
  const notice = r.sent.length ? `Publishing to ${r.sent.join(", ")}.` : "Nothing was published.";
  return r.blocked.length
    ? { text: `${notice} Not ready: ${r.blocked.join(" ")}`, ok: false }
    : { text: notice, ok: true };
}
