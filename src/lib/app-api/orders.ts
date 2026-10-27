import type {
  ActivityItem,
  ActivityResponse,
  OrdersResponse,
  ProblemItem,
  ReturnItem,
  ReturnsResponse,
  UpdatesResponse,
} from "@/contract/app-v1";
import { theOwner } from "@/contract/app-v1";
import { db } from "@/db/client";
import { countOpenProblems, listOpenProblems, ownerEmail } from "@/db/ops";
import { countStoppedUpdates, stoppedUpdates } from "@/db/push-jobs";
import { pendingCancelRequests, salesSummary } from "@/db/sales";
import { listMembers } from "@/db/team";
import { channelName } from "@/domain/channels/names";
import { describeProblem, reconnectHref } from "@/domain/ops/problems";
import { describeChange, describeError, jobBadge } from "@/domain/ops/updates";
import { marketplaceTrouble } from "@/lib/channel-status";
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
  const [cancels, counts, problems, stopped, s, prev] = await Promise.all([
    pendingCancelRequests(workspaceId),
    sql<{ returns: number }[]>`
      select count(*)::int as returns from public.return_requests where workspace_id = ${workspaceId} and status = 'pending'`,
    countOpenProblems(workspaceId),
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
      line: c.line,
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
    problems,
  };
}

export async function updatesFor(workspaceId: string, isOwner: boolean): Promise<UpdatesResponse> {
  const sql = db();
  const ask = isOwner ? undefined : theOwner((await ownerEmail(workspaceId))?.email);
  const [jobs, stopped, open, trouble] = await Promise.all([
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
        sync_enabled: boolean | null;
        account_status: string | null;
        removed: boolean | null;
        listing: string | null;
      }[]
    >`
      select j.id, j.kind, j.status, j.attempts, j.desired, j.next_attempt_at, j.last_error, j.created_at,
             a.channel, a.sync_enabled, a.status as account_status, a.deleted_at is not null as removed,
             coalesce(l.title_snapshot, l.external_listing_id) as listing
      from public.push_jobs j
      left join public.channel_accounts a on a.id = j.channel_account_id
      left join public.channel_listings l on l.id = j.channel_listing_id
      where j.workspace_id = ${workspaceId} and j.status <> 'superseded'
      order by j.created_at desc
      limit 100`,
    stoppedUpdates(workspaceId),
    listOpenProblems(workspaceId),
    marketplaceTrouble(workspaceId),
  ]);
  // As the web: a stopped update shows once, under Stopped updates with its Retry.
  const problems: ProblemItem[] = open.map((p) => {
    const view = describeProblem({
      kind: p.kind,
      details: p.details ?? {},
      marketplace: p.channel ? channelName(p.channel) : null,
      reconnectHref: p.channel ? reconnectHref(p.channel) : null,
      accountId: p.channel_account_id,
      productId: p.product_id,
      productTitle: p.product_title,
      listingTitle: p.listing_title,
      orderId: p.order_id,
      isOwner,
      owner: ask,
    });
    const lastSeen = typeof p.details?.last_seen_at === "string" ? p.details.last_seen_at : null;
    // The web's links, as the app's screens: Reconnect happens on Marketplaces.
    const href = view.action?.href ?? "";
    const label = view.action?.label ?? "";
    const open: ProblemItem["open"] =
      p.product_id && href === `/app/catalogue/${p.product_id}`
        ? { kind: "product", productId: p.product_id, label: label || "Open the product" }
        : href === "/app/catalogue"
          ? { kind: "products", label: label || "Go to products" }
          : href.startsWith("/connect/")
            ? { kind: "marketplaces", label: label || "Reconnect" }
            : href === "/app/catalogue/review"
              ? { kind: "importCheck", label: label || "Check imported listings" }
              : null;
    return {
      id: p.id,
      title: view.title,
      body: view.body,
      severe: p.severity === 1,
      when: ukDateTime(p.created_at),
      repeats: view.repeats && lastSeen ? `happened ${view.repeats} times, last at ${ukDateTime(lastSeen)}` : null,
      open,
      // Disconnecting happens on the app's own confirm sheet, as on the web.
      alternative:
        view.alternative && p.channel_account_id
          ? { kind: "disconnect", accountId: p.channel_account_id, label: view.alternative.label }
          : null,
      note: view.note,
      dismissible: view.dismissible,
    };
  });
  const stoppedIds = new Set(stopped.map((j) => j.id));
  return {
    trouble,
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
      const stillStopped = stoppedIds.has(j.id);
      const { badge: st, held } = jobBadge(
        { status: j.status, kind: j.kind, stillStopped },
        j.channel
          ? {
              name: channelName(j.channel),
              syncEnabled: j.sync_enabled ?? true,
              status: j.account_status ?? "healthy",
              removed: j.removed ?? false,
            }
          : null,
      );
      return {
        id: j.id,
        when: ukDateTime(j.created_at),
        channelName: j.channel ? channelName(j.channel) : "",
        listing: j.listing ?? "",
        change: describeChange(j.kind, j.desired),
        status: st,
        detail:
          held ??
          (j.status === "failed" && j.next_attempt_at
            ? `Tried ${j.attempts} time${j.attempts === 1 ? "" : "s"}, trying again at ${ukTime(j.next_attempt_at)}`
            : j.status === "dead" && stillStopped && j.last_error
              ? describeError(j.last_error) || null
              : null),
        failed: j.status === "dead" && stillStopped,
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
      select l.id, l.level, l.message, l.created_at, l.context->>'actor_user_id' as actor, p.id as product_id
      from public.activity_log l
      -- A removed product has no page to open, so its lines don't link.
      left join public.skus s on s.id = l.sku_id and s.deleted_at is null
      left join public.products p on p.id = s.product_id and p.deleted_at is null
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
      removed: boolean;
    }[]
  >`
    select * from (
      select r.id, r.quantity, r.reason, r.status, r.occurred_at, r.external_order_id, r.created_at,
             a.channel, s.sku, p.title,
             coalesce(s.deleted_at is not null or p.deleted_at is not null, false) as removed,
             row_number() over (partition by r.status = 'pending' order by r.created_at desc) as n
      from public.return_requests r
      left join public.channel_accounts a on a.id = r.channel_account_id
      left join public.skus s on s.id = r.sku_id
      left join public.products p on p.id = s.product_id
      where r.workspace_id = ${workspaceId}
    ) x
    -- Every return still waiting, however old; the last 100 decided.
    where x.status = 'pending' or x.n <= 100
    order by x.created_at desc`;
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
    removed: r.removed,
  });
  return {
    pending: rows.filter((r) => r.status === "pending").map(item),
    decided: rows
      .filter((r) => r.status !== "pending")
      .map((r) => ({ ...item(r), outcome: r.status === "restocked" ? "Put back on sale" : "Not restocked" })),
  };
}
