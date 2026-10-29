import { plainMarketplaceMessage } from "@/domain/channels/messages";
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

export function describeError(e: unknown): string {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string")
    return plainMarketplaceMessage((e as { message: string }).message);
  return "";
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
