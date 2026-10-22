import type {
  ActivityItem,
  ActivityResponse,
  OrdersResponse,
  ProblemItem,
  ReturnItem,
  ReturnsResponse,
  UpdatesResponse,
} from "@/contract/app-v1";
import { db } from "@/db/client";
import { listOpenProblems } from "@/db/ops";
import { countStoppedUpdates, stoppedUpdates } from "@/db/push-jobs";
import { pendingCancelRequests, salesSummary } from "@/db/sales";
import { listMembers } from "@/db/team";
import { channelName } from "@/domain/channels/names";
import { describeProblem, reconnectHref } from "@/domain/ops/problems";
import { describeChange, describeError, JOB_STATUS } from "@/domain/ops/updates";
import { ukDateTime, ukTime } from "@/lib/time";

/**
 * Orders, Updates, all activity and Returns for the phone, with the web's queries and words
 * (src/app/app/sales, sync and returns). Every query is scoped to the caller's workspace.
 */

function money(minor: number): string {
  return `£${(minor / 100).toLocaleString("en-GB", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "+12% on the previous period", or null when there is nothing earlier to compare. */
function change(now: number, before: number): { text: string; up: boolean } | null {
  if (before === 0) return null;
  const pct = Math.round(((now - before) / before) * 100);
  return { text: `${pct >= 0 ? "+" : ""}${pct}% on the previous period`, up: pct >= 0 };
}

function dayLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

export async function ordersFor(
  workspaceId: string,
  showSales: boolean,
  days: 7 | 30 | 90,
  now: Date = new Date(),
): Promise<OrdersResponse> {
  const sql = db();
  const from = new Date(now.getTime() - days * 86_400_000);
  const before = new Date(from.getTime() - days * 86_400_000);
  const [cancels, counts, stopped, s, prev] = await Promise.all([
    pendingCancelRequests(workspaceId),
    sql<{ returns: number; problems: number }[]>`
      select
        (select count(*)::int from public.return_requests where workspace_id = ${workspaceId} and status = 'pending') as returns,
        (select count(*)::int from public.incidents
          where workspace_id = ${workspaceId} and status <> 'resolved' and kind <> 'push_dead') as problems`,
    countStoppedUpdates(workspaceId),
    showSales ? salesSummary(workspaceId, from, now) : null,
    showSales ? salesSummary(workspaceId, before, from) : null,
  ]);
  const best = s?.byMarketplace[0];
  const peak = s ? Math.max(1, ...s.daily.map((d) => d.revenueMinor)) : 0;
  return {
    cancelRequests: cancels.map((c) => ({
      channel: c.channel,
      channelName: channelName(c.channel),
      orderId: c.orderId,
      title: c.title,
    })),
    sales:
      s && prev
        ? {
            days,
            tiles: [
              {
                label: "Revenue",
                value: money(s.revenueMinor),
                change: change(s.revenueMinor, prev.revenueMinor),
                hint: null,
              },
              {
                label: "Orders",
                value: s.orders.toLocaleString("en-GB"),
                change: change(s.orders, prev.orders),
                hint: null,
              },
              {
                label: "Items sold",
                value: s.units.toLocaleString("en-GB"),
                change: change(s.units, prev.units),
                hint: null,
              },
              {
                label: "Last units sold safely",
                value: s.overSellsPrevented.toLocaleString("en-GB"),
                change: null,
                hint: "Sales of your last one. Mastore took it off your other marketplaces straight away, so it could not sell twice",
              },
            ],
            daily: s.daily.map((d) => ({
              day: d.day,
              label: dayLabel(d.day),
              revenueMinor: d.revenueMinor,
              revenue: money(d.revenueMinor),
              units: d.units,
            })),
            peak: money(peak),
            byMarketplace: s.byMarketplace.map((m) => ({
              channel: m.channel,
              channelName: channelName(m.channel),
              revenue: money(m.revenueMinor),
              share: s.revenueMinor ? Math.round((m.revenueMinor / s.revenueMinor) * 100) : 0,
              orders: m.orders,
              units: m.units,
            })),
            best: best ? `${channelName(best.channel)} made the most this period, ${money(best.revenueMinor)}.` : null,
            bestSellers: s.bestSellers.map((b) => ({
              productId: b.productId,
              title: b.title,
              units: b.units,
              revenue: money(b.revenueMinor),
            })),
          }
        : null,
    returnsToDecide: counts[0]?.returns ?? 0,
    needsAttention: stopped,
    problems: counts[0]?.problems ?? 0,
  };
}

export async function updatesFor(workspaceId: string, isOwner: boolean): Promise<UpdatesResponse> {
  const sql = db();
  const [jobs, stopped, open] = await Promise.all([
    sql<
      {
        id: string;
        kind: string;
        status: string;
        attempts: number;
        desired: { quantity?: number } | null;
        next_attempt_at: Date | null;
        last_error: unknown;
        created_at: Date;
        channel: string | null;
        listing: string | null;
      }[]
    >`
      select j.id, j.kind, j.status, j.attempts, j.desired, j.next_attempt_at, j.last_error, j.created_at,
             a.channel, coalesce(l.title_snapshot, l.external_listing_id) as listing
      from public.push_jobs j
      left join public.channel_accounts a on a.id = j.channel_account_id
      left join public.channel_listings l on l.id = j.channel_listing_id
      where j.workspace_id = ${workspaceId} and j.status <> 'superseded'
      order by j.created_at desc
      limit 100`,
    stoppedUpdates(workspaceId),
    listOpenProblems(workspaceId),
  ]);
  // As the web: a stopped update shows once, under Needs attention with its Retry.
  const problems: ProblemItem[] = open.map((p) => {
    const view = describeProblem({
      kind: p.kind,
      details: p.details ?? {},
      marketplace: p.channel ? channelName(p.channel) : null,
      reconnectHref: p.channel ? reconnectHref(p.channel) : null,
      productId: p.product_id,
      productTitle: p.product_title,
      listingTitle: p.listing_title,
      orderId: p.order_id,
      isOwner,
    });
    const lastSeen = typeof p.details?.last_seen_at === "string" ? p.details.last_seen_at : null;
    // The web's links, where the app has the screen; where it doesn't yet, said plainly.
    const href = view.action?.href ?? "";
    const open: ProblemItem["open"] =
      p.product_id && href === `/app/catalogue/${p.product_id}`
        ? { kind: "product", productId: p.product_id, label: view.action?.label ?? "Open the product" }
        : href === "/app/catalogue"
          ? { kind: "products", label: view.action?.label ?? "Go to products" }
          : null;
    const laterStep = href.startsWith("/connect/")
      ? `${view.action?.label ?? "Reconnect"} on mastorehq.com.`
      : href === "/app/catalogue/review"
        ? "Check imported listings under Products on mastorehq.com."
        : null;
    return {
      id: p.id,
      title: view.title,
      body: view.body,
      severe: p.severity === 1,
      when: ukDateTime(p.created_at),
      repeats: view.repeats && lastSeen ? `happened ${view.repeats} times, last at ${ukDateTime(lastSeen)}` : null,
      open,
      note: laterStep ?? view.note,
      dismissible: view.dismissible,
    };
  });
  return {
    problems,
    stopped: stopped.map((j) => ({
      id: j.id,
      when: ukDateTime(j.finished_at ?? j.created_at),
      channelName: channelName(j.channel),
      listing: j.product_title ?? j.listing_title ?? j.external_listing_id,
      productId: j.product_id,
      change: describeChange(j.kind, j.desired as { quantity?: number } | null),
      why: describeError(j.last_error) || "Stopped",
    })),
    recent: jobs.map((j) => {
      const st = JOB_STATUS[j.status] ?? { label: j.status, tone: "neutral" as const };
      return {
        id: j.id,
        when: ukDateTime(j.created_at),
        channelName: j.channel ? channelName(j.channel) : "",
        listing: j.listing ?? "",
        change: describeChange(j.kind, j.desired),
        status: st,
        detail:
          j.status === "failed" && j.next_attempt_at
            ? `Tried ${j.attempts} time${j.attempts === 1 ? "" : "s"}, trying again at ${ukTime(j.next_attempt_at)}`
            : j.status === "dead" && j.last_error
              ? describeError(j.last_error) || null
              : null,
        failed: j.status === "dead",
      };
    }),
  };
}

/** The activity feed, newest first, a batch at a time. Home shows the first 30; All activity the rest. */
export async function activityFor(workspaceId: string, offset: number, limit: number): Promise<ActivityResponse> {
  const sql = db();
  const [rows, members] = await Promise.all([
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
      order by l.created_at desc, l.id desc
      limit ${limit + 1} offset ${offset}`,
    listMembers(workspaceId),
  ]);
  // With a team, each change made by a person says who made it (as the web does).
  const emailOf = new Map(members.length > 1 ? members.map((m) => [m.user_id, m.email ?? ""]) : []);
  return {
    items: rows.slice(0, limit).map((a) => {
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
    next: rows.length > limit ? offset + limit : null,
  };
}

export async function returnsFor(workspaceId: string): Promise<ReturnsResponse> {
  const rows = await db()<
    {
      id: string;
      quantity: number;
      reason: string | null;
      status: string;
      occurred_at: Date;
      external_order_id: string;
      channel: string | null;
      sku: string | null;
      title: string | null;
    }[]
  >`
    select r.id, r.quantity, r.reason, r.status, r.occurred_at, r.external_order_id,
           a.channel, s.sku, p.title
    from public.return_requests r
    left join public.channel_accounts a on a.id = r.channel_account_id
    left join public.skus s on s.id = r.sku_id
    left join public.products p on p.id = s.product_id
    where r.workspace_id = ${workspaceId}
    order by r.created_at desc
    limit 200`;
  const item = (r: (typeof rows)[number]): ReturnItem => ({
    id: r.id,
    title: r.title ?? r.sku ?? "Unknown item",
    line: [
      r.channel ? channelName(r.channel) : "",
      `order ${r.external_order_id}`,
      `×${r.quantity}`,
      ukDateTime(r.occurred_at),
      ...(r.reason ? [r.reason] : []),
    ]
      .filter(Boolean)
      .join(" · "),
  });
  return {
    pending: rows.filter((r) => r.status === "pending").map(item),
    decided: rows
      .filter((r) => r.status !== "pending")
      .map((r) => ({ ...item(r), outcome: r.status === "restocked" ? "Put back on sale" : "Not restocked" })),
  };
}
