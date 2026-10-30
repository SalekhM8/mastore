import { plainMarketplaceMessage } from "../channels/messages";
/**
 * How the Updates page words a push job: its status and the change it carries. The web's Updates
 * page and the phone app both use these.
 */

export const JOB_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "neutral" | "orange" }> = {
  queued: { label: "Waiting", tone: "neutral" },
  running: { label: "Sending…", tone: "orange" },
  succeeded: { label: "Done", tone: "ok" },
  failed: { label: "Trying again", tone: "warn" },
  superseded: { label: "Replaced by a newer update", tone: "neutral" },
  dead: { label: "Stopped", tone: "bad" },
};

type Badge = { label: string; tone: "ok" | "warn" | "bad" | "neutral" | "orange" };

/**
 * A job's badge in Recent updates, and a line under it when it needs explaining. A waiting update on
 * a shop Mastore isn't sending to says why; a stopped one that no longer needs the seller (not under
 * Stopped updates: a later update fixed it, or its listing ended) says so instead of showing red.
 */
export function jobBadge(
  job: { status: string; kind: string; stillStopped: boolean },
  shop: { name: string; syncEnabled: boolean; status: string; removed: boolean } | null,
): { badge: Badge; held: string | null } {
  if ((job.status === "queued" || job.status === "failed") && shop) {
    if (shop.removed) return { badge: { label: "Not sent", tone: "neutral" }, held: `${shop.name} was disconnected.` };
    if (shop.status === "auth_revoked")
      return { badge: { label: "On hold", tone: "warn" }, held: `Goes once ${shop.name} is reconnected.` };
    if (!shop.syncEnabled && (job.kind === "stock" || job.kind === "relist"))
      return { badge: { label: "On hold", tone: "neutral" }, held: `Sync is off for ${shop.name}.` };
  }
  // A shop that lost its sign-in gets its stopped updates sent again once reconnected.
  if (job.status === "dead" && !job.stillStopped && shop?.status === "auth_revoked" && !shop.removed)
    return { badge: { label: "On hold", tone: "warn" }, held: `Goes once ${shop.name} is reconnected.` };
  if (job.status === "dead" && !job.stillStopped)
    return { badge: { label: "No longer needed", tone: "neutral" }, held: null };
  return { badge: JOB_STATUS[job.status] ?? { label: job.status, tone: "neutral" }, held: null };
}

/**
 * Why an update stopped, in the seller's words. A marketplace's refusal (terminal) is already worded
 * for the seller by its connector; the other kinds carry a technical message, so they are said plainly.
 */
export function describeError(e: unknown): string {
  if (!e || typeof e !== "object") return "";
  const kind = (e as { kind?: unknown }).kind;
  if (kind === "retryable") return "The marketplace didn't answer after several tries. Retry, or try again later.";
  if (kind === "rate_limited")
    return "The marketplace asked Mastore to slow down and the tries ran out. Retry in a few minutes.";
  if (kind === "auth_revoked")
    return "The marketplace stopped accepting Mastore's sign-in. Reconnect it on Marketplaces.";
  const message = (e as { message?: unknown }).message;
  return typeof message === "string" ? plainMarketplaceMessage(message) : "";
}

/**
 * A stopped update that a later one on the same listing put right (the same change sent again and
 * accepted, or a publish that went live after all). Shown as settled, not as a problem.
 */
export function putRightLater(
  job: { status: string; kind: string; channel_listing_id: string | null; created_at: string },
  all: readonly { status: string; kind: string; channel_listing_id: string | null; created_at: string }[],
  listingStatus: string | null,
): boolean {
  if (job.status !== "dead") return false;
  if (job.kind === "listing_create" && listingStatus === "active") return true;
  return all.some(
    (o) =>
      o.channel_listing_id === job.channel_listing_id &&
      o.kind === job.kind &&
      o.status === "succeeded" &&
      o.created_at > job.created_at,
  );
}

export function describeChange(kind: string, desired: { quantity?: number } | null): string {
  switch (kind) {
    case "delist":
      return "End listing";
    case "stock":
    case "relist":
      return `Quantity → ${desired?.quantity ?? 0}`;
    case "listing_create":
      return "Publish listing";
    case "listing_update":
      return "Update details";
    case "price":
      return "Update price";
    default:
      return kind;
  }
}
