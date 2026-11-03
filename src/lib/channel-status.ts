import { accountHealth } from "@/db/channel-accounts";
import { channelName } from "@/domain/channels/names";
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
  if (s.state === "queued") return "Import starting…";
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

/**
 * Connected marketplaces whose last health check failed, with what failed in the seller's words, for
 * Dashboard, Home and Updates (Marketplaces shows the same lines on each shop). A shop that lost its
 * sign-in is left out: its own problem card says what to do.
 */
export interface MarketplaceTrouble {
  accountId: string;
  channelName: string;
  lines: string[];
}

export function troubleFor(
  accounts: readonly { id: string; channelName: string; status: string; health: HealthState | undefined }[],
): MarketplaceTrouble[] {
  return accounts
    .filter((a) => a.status !== "auth_revoked" && a.health && !a.health.ok && a.health.failed.length > 0)
    .map((a) => ({
      accountId: a.id,
      channelName: a.channelName,
      lines: (a.health as HealthState).failed.map((f) => `Can't ${f.label}: ${f.message}`),
    }));
}

/** The workspace's marketplaces in trouble, read and worded for Home and Updates in the app. */
export async function marketplaceTrouble(workspaceId: string): Promise<MarketplaceTrouble[]> {
  return troubleFor(
    (await accountHealth(workspaceId)).map((a) => ({
      id: a.id,
      channelName: channelName(a.channel),
      status: a.status,
      health: (a.health ?? undefined) as HealthState | undefined,
    })),
  );
}
