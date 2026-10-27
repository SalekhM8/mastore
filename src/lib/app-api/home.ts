import type { HomeResponse } from "@/contract/app-v1";
import { db } from "@/db/client";
import { countSyncedListings } from "@/db/listings";
import { countOpenProblems } from "@/db/ops";
import { countStoppedUpdates, countWaitingUpdates } from "@/db/push-jobs";
import { pendingCancelRequests } from "@/db/sales";
import { channelName } from "@/domain/channels/names";
import { marketplaceTrouble } from "@/lib/channel-status";
import { waitingCount } from "@/lib/operations/review";
import { activityFor } from "./orders";

/**
 * Everything Home shows, in one call, with the same counts and rules as the web Dashboard
 * (src/app/app/page.tsx). Direct queries in parallel, every one scoped to the caller's workspace.
 */
export async function homeFor(workspaceId: string): Promise<HomeResponse> {
  const sql = db();
  const [counts, listings, problems, queued, stopped, toCheck, cancels, trouble, activity] = await Promise.all([
    sql<{ marketplaces: number; returns: number }[]>`
      select
        (select count(*)::int from public.channel_accounts
          where workspace_id = ${workspaceId} and deleted_at is null) as marketplaces,
        (select count(*)::int from public.return_requests
          where workspace_id = ${workspaceId} and status = 'pending') as returns`,
    countSyncedListings(workspaceId),
    countOpenProblems(workspaceId),
    countWaitingUpdates(workspaceId),
    countStoppedUpdates(workspaceId),
    waitingCount(workspaceId),
    pendingCancelRequests(workspaceId),
    marketplaceTrouble(workspaceId),
    activityFor(workspaceId, 0, 30),
  ]);
  const c = counts[0];
  return {
    stats: {
      marketplaces: c?.marketplaces ?? 0,
      listingsSynced: listings,
      importedToCheck: toCheck,
      updatesWaiting: queued,
      needsAttention: stopped,
      problems,
      returnsToDecide: c?.returns ?? 0,
    },
    cancelRequests: cancels.map((p) => ({
      channel: p.channel,
      channelName: channelName(p.channel),
      orderId: p.orderId,
      line: p.line,
      title: p.title,
    })),
    trouble,
    activity: activity.items,
  };
}
