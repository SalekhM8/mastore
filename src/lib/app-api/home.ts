import type { ActivityItem, HomeResponse } from "@/contract/app-v1";
import { db } from "@/db/client";
import { countStoppedUpdates } from "@/db/push-jobs";
import { pendingCancelRequests } from "@/db/sales";
import { listMembers } from "@/db/team";
import { channelName } from "@/domain/channels/names";
import { waitingCount } from "@/lib/operations/review";
import { ukDateTime } from "@/lib/time";

/**
 * Everything Home shows, in one call, with the same counts and rules as the web Dashboard
 * (src/app/app/page.tsx). Direct queries in parallel, every one scoped to the caller's workspace.
 */
export async function homeFor(workspaceId: string): Promise<HomeResponse> {
  const sql = db();
  const [counts, stopped, toCheck, cancels, activity, members] = await Promise.all([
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
    sql<
      {
        id: string;
        level: ActivityItem["level"];
        message: string;
        created_at: Date;
        actor: string | null;
        product_id: string | null;
      }[]
    >`
      select l.id, l.level, l.message, l.created_at, l.context->>'actor_user_id' as actor, s.product_id
      from public.activity_log l
      left join public.skus s on s.id = l.sku_id
      where l.workspace_id = ${workspaceId}
      order by l.created_at desc
      limit 30`,
    listMembers(workspaceId),
  ]);
  const c = counts[0];
  // With a team, each change made by a person says who made it (as the web does).
  const emailOf = new Map(members.length > 1 ? members.map((m) => [m.user_id, m.email ?? ""]) : []);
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
    activity: activity.map((a) => {
      const email = a.actor ? emailOf.get(a.actor) : undefined;
      return {
        id: a.id,
        level: a.level,
        message: a.message,
        when: ukDateTime(a.created_at),
        productId: a.product_id,
        by: email && !a.message.includes(email) ? email : null,
      };
    }),
  };
}
