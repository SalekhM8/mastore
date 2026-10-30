import { type ChannelAccountRow, mergeAccountSettings, setAccountStatus } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { listManagedListings, toListingRef } from "@/db/listings";
import { logActivity, resolveIncidents } from "@/db/ops";
import type { PushResult } from "@/domain/channels/types";
import { withContext } from "@/lib/log";
import { inngest } from "./client";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";

/**
 * Every read Mastore relies on, tried against each connected shop. A marketplace can change its API
 * without notice (Etsy, 20 Oct 2026: listing reads started refusing an option and price, import and
 * stock checks failed quietly). A failing read marks the shop as needing attention with the
 * marketplace's own reason, shown on Marketplaces; it clears itself when reads work again.
 */

export interface HealthCheck {
  readonly check: "orders" | "listings" | "stock" | "details";
  readonly label: string;
  readonly message: string;
}

export interface HealthState {
  readonly checked_at: string;
  readonly ok: boolean;
  readonly failed: readonly HealthCheck[];
}

const LABEL: Record<HealthCheck["check"], string> = {
  orders: "read your orders",
  listings: "read your listings",
  stock: "read your stock",
  details: "read a listing's price and title",
};

function failure(r: Exclude<PushResult<unknown>, { kind: "ok" }>): string | null {
  // Busy is not broken: a rate limit clears by itself.
  if (r.kind === "rate_limited") return null;
  if (r.kind === "terminal") return r.messageForSeller;
  if (r.kind === "auth_revoked") return "The marketplace no longer accepts Mastore's sign-in. Reconnect it.";
  return r.message;
}

export async function checkAccountHealth(row: ChannelAccountRow): Promise<HealthState | { skipped: string }> {
  const connector = getConnector(row.channel);
  if (!connector) return { skipped: "no_connector" };
  const loaded = await loadFreshAccount(row.channel, row.id);
  if (!loaded.ok) return { skipped: loaded.reason };
  const ctx = loaded.context;
  const failed: HealthCheck[] = [];
  const note = (check: HealthCheck["check"], r: PushResult<unknown>) => {
    if (r.kind === "ok") return;
    const message = failure(r);
    if (message) failed.push({ check, label: LABEL[check], message });
  };

  note("orders", await connector.pullOrders(ctx, new Date(Date.now() - 86_400_000).toISOString()));
  note("listings", await connector.listRemoteListings(ctx));
  const managed = (await listManagedListings(row.id)).filter((l) => l.status === "active").slice(0, 3);
  if (managed.length > 0) {
    note("stock", await connector.pullListingQuantities(ctx, managed.map(toListingRef)));
    const first = managed[0];
    if (connector.snapshotListing && first) note("details", await connector.snapshotListing(ctx, toListingRef(first)));
  }

  const state: HealthState = { checked_at: new Date().toISOString(), ok: failed.length === 0, failed };
  const label = CHANNEL_LABEL[row.channel];
  const before = (row.account_settings.health ?? null) as HealthState | null;
  // What the marketplace needs set up before a first listing, kept so Marketplaces can show it.
  const readiness = connector.shopReadiness ? await connector.shopReadiness(ctx) : null;
  await mergeAccountSettings(row.id, {
    health: state,
    ...(readiness?.kind === "ok" ? { readiness: { checked_at: state.checked_at, items: readiness.value } } : {}),
  });

  // Every check signed in and passed: a "reconnect" notice from before is out of date.
  if (state.ok && row.status !== "auth_revoked") {
    await resolveIncidents({ workspaceId: row.workspace_id, kind: "auth_revoked", channelAccountId: row.id });
  }
  if (!state.ok && row.status === "healthy") {
    const what = failed.map((f) => f.label).join(", ");
    await setAccountStatus(row.id, "degraded", `Mastore cannot ${what}.`);
    await logActivity({
      workspaceId: row.workspace_id,
      channelAccountId: row.id,
      level: "error",
      message: `${label}: Mastore cannot ${what}. ${failed[0]?.message ?? ""} Mastore keeps trying and tells you here when it works again.`,
      context: { failed },
    });
    withContext({ workspaceId: row.workspace_id, channel: row.channel, channelAccountId: row.id }).error(
      { failed: failed.map((f) => f.check) },
      "shop health check failed",
    );
  } else if (state.ok && row.status === "degraded" && before && !before.ok) {
    await setAccountStatus(row.id, "healthy");
    await logActivity({
      workspaceId: row.workspace_id,
      channelAccountId: row.id,
      message: `${label}: syncing normally again.`,
    });
  }
  return state;
}

/** When the scheduled check next runs: minute 41 of every third hour, UTC (the cron below). */
export function nextHealthCheckAt(now: Date = new Date()): Date {
  const next = new Date(now);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(41);
  next.setUTCHours(next.getUTCHours() - (next.getUTCHours() % 3));
  while (next <= now) next.setUTCHours(next.getUTCHours() + 3);
  return next;
}

export const shopHealthCheck = inngest.createFunction(
  { id: "shop-health-check", triggers: [{ cron: "41 */3 * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => {
    const accounts = await step.run(
      "accounts",
      () =>
        db()<ChannelAccountRow[]>`
        select * from public.channel_accounts
        where deleted_at is null and status in ('healthy','degraded')
          and not exists (select 1 from public.workspaces sw where sw.id = channel_accounts.workspace_id and sw.settings ? 'sync_stopped_at')`,
    );
    const results: Record<string, unknown> = {};
    for (const a of accounts) {
      results[a.id] = await step.run(`health-${a.id}`, () => checkAccountHealth(a as ChannelAccountRow));
    }
    return results;
  },
);
