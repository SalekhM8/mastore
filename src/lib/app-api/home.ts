import type { HomeResponse } from "@/contract/app-v1";
import { db } from "@/db/client";
import { countStoppedUpdates } from "@/db/push-jobs";
import { pendingCancelRequests } from "@/db/sales";
import { channelName } from "@/domain/channels/names";
import { waitingCount } from "@/lib/operations/review";
import { activityFor } from "./orders";

/**
 * Everything Home shows, in one call, with the same counts and rules as the web Dashboard
 * (src/app/app/page.tsx). Direct queries in parallel, every one scoped to the caller's workspace.
 */
export async function homeFor(workspaceId: string): Promise<HomeResponse> {
  const sql = db();
  const [counts, stopped, toCheck, cancels, activity] = await Promise.all([
    sql<{ marketplaces: number; listings: number; problems: number; queued: number; returns: number }[]>`
      select
        (select count(*)::int from public.channel_accounts
          where workspace_id = ${workspaceId} and deleted_at is null) as marketplaces,
        (select count(*)::int from public.channel_listings
          where workspace_id = ${workspaceId} and managed) as listings,
        -- Dismissed problems are resolved too. A stopped update is counted under Needs attention only.
        (select count(*)::int from public.incidents
          where workspace_id = ${workspaceId} and status <> 'resolved' and kind <> 'push_dead') as problems,
        (select count(*)::int from public.push_jobs
          where workspace_id = ${workspaceId} and status in ('queued', 'running', 'failed')) as queued,
        (select count(*)::int from public.return_requests
          where workspace_id = ${workspaceId} and status = 'pending') as returns`,
    countStoppedUpdates(workspaceId),
    waitingCount(workspaceId),
    pendingCancelRequests(workspaceId),
    activityFor(workspaceId, 0, 30),
  ]);
  const c = counts[0];
  return {
    stats: {
      marketplaces: c?.marketplaces ?? 0,
      listingsSynced: c?.listings ?? 0,
      importedToCheck: toCheck,
      updatesWaiting: c?.queued ?? 0,
      needsAttention: stopped,
      problems: c?.problems ?? 0,
      returnsToDecide: c?.returns ?? 0,
    },
    cancelRequests: cancels.map((p) => ({
      channel: p.channel,
      channelName: channelName(p.channel),
      orderId: p.orderId,
      title: p.title,
    })),
    activity: activity.items,
  };
}
