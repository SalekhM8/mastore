import type { HealthState } from "@/jobs/health";
import { ukDateTime, ukTime } from "@/lib/time";

/**
 * How a connected marketplace is described to the seller: its status, its health line and its import.
 * The web's Marketplaces page and the phone app both use these.
 */

export const ACCOUNT_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "bad" | "neutral" }> = {
  connecting: { label: "Connecting", tone: "neutral" },
  healthy: { label: "Connected", tone: "ok" },
  degraded: { label: "Needs attention", tone: "warn" },
  auth_revoked: { label: "Reconnect needed", tone: "bad" },
  disconnected: { label: "Disconnected", tone: "bad" },
};

export interface ImportStatus {
  state?: string;
  seen?: number;
  created?: number;
  linked?: number;
  skipped?: number;
  error?: string;
  finished_at?: string;
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

export function describeImport(s: ImportStatus | undefined): string {
  if (!s?.state) return "Not imported yet";
  if (s.state === "running") return `Importing… ${s.seen ?? 0} so far`;
  if (s.state === "failed") return `Import failed: ${s.error ?? "unknown error"}`;
  const parts = [
    `${s.created ?? 0} new product${s.created === 1 ? "" : "s"}`,
    ...(s.linked ? [`${s.linked} already in Mastore`] : []),
    ...(s.skipped ? [`${s.skipped} left out (drafts or removed in Mastore)`] : []),
  ];
  return `Imported ${plural(s.seen ?? 0, "listing")}${s.finished_at ? ` on ${ukDateTime(s.finished_at)}` : ""}: ${parts.join(", ")}`;
}

/** "All checks passed · 12 Oct, 15:35", or when it was last checked and when it is checked next. */
export function healthLine(health: HealthState, nextCheck: Date): string {
  return health.ok
    ? `All checks passed · ${ukDateTime(health.checked_at)}`
    : `Last checked ${ukDateTime(health.checked_at)}. Checked every 3 hours; next check about ${ukTime(nextCheck)}, or press Check this shop now.`;
}
