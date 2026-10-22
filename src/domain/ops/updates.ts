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
    return (e as { message: string }).message;
  return "";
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
