import { db } from "./client";
import { logActivity } from "./ops";

/**
 * Sales figures for the dashboard and the weekly email, from the ledger. A sale line counts once;
 * a line later cancelled, or returned (a return request exists for it), is taken off. Revenue is the
 * item price before marketplace fees and postage. Service connection only.
 */

export interface SalesSummary {
  revenueMinor: number;
  orders: number;
  units: number;
  byMarketplace: { channel: string; revenueMinor: number; orders: number; units: number }[];
  bestSellers: { productId: string | null; title: string; units: number; revenueMinor: number }[];
  /** One row per UK day in the range, oldest first, zero-filled. */
  daily: { day: string; revenueMinor: number; units: number }[];
  /** Sales that took an item to 0 and made Mastore end or zero it on another marketplace. */
  overSellsPrevented: number;
}

export async function salesSummary(workspaceId: string, from: Date, to: Date): Promise<SalesSummary> {
  const sql = db();
  const lines = sql`
    select e.seq, a.channel, e.metadata->>'external_order_id' as order_id, e.source_channel_account_id as account_id,
           -e.quantity_delta as units, coalesce((e.metadata->>'unit_price_minor')::bigint, 0) as unit_price,
           p.id as product_id, p.title, (e.occurred_at at time zone 'Europe/London')::date as day
    from public.ledger_events e
    left join public.channel_accounts a on a.id = e.source_channel_account_id
    left join public.skus s on s.id = e.sku_id
    left join public.products p on p.id = s.product_id
    where e.workspace_id = ${workspaceId} and e.kind = 'sale' and e.occurred_at >= ${from} and e.occurred_at < ${to}
      and not exists (
        select 1 from public.ledger_events c
        where c.workspace_id = e.workspace_id and c.kind = 'cancellation'
          and c.source_channel_account_id is not distinct from e.source_channel_account_id
          and c.metadata->>'external_order_id' = e.metadata->>'external_order_id'
          and c.metadata->>'external_line_id' = e.metadata->>'external_line_id')
      and not exists (
        select 1 from public.return_requests r
        where r.workspace_id = e.workspace_id and r.channel_account_id = e.source_channel_account_id
          and r.external_order_id = e.metadata->>'external_order_id'
          and r.external_line_id = e.metadata->>'external_line_id')`;

  const [totals, byMarketplace, bestSellers, daily, prevented] = await Promise.all([
    sql<{ revenue: string; orders: number; units: number }[]>`
      with l as (${lines})
      select coalesce(sum(units * unit_price), 0) as revenue,
             count(distinct (account_id, order_id))::int as orders,
             coalesce(sum(units), 0)::int as units
      from l`,
    sql<{ channel: string | null; revenue: string; orders: number; units: number }[]>`
      with l as (${lines})
      select channel, sum(units * unit_price) as revenue, count(distinct (account_id, order_id))::int as orders,
             sum(units)::int as units
      from l group by channel order by sum(units * unit_price) desc`,
    sql<{ product_id: string | null; title: string | null; units: number; revenue: string }[]>`
      with l as (${lines})
      select product_id, max(title) as title, sum(units)::int as units, sum(units * unit_price) as revenue
      from l group by product_id order by sum(units) desc, sum(units * unit_price) desc limit 10`,
    sql<{ day: string; revenue: string; units: number }[]>`
      with l as (${lines}),
      days as (
        select generate_series((${from}::timestamptz at time zone 'Europe/London')::date,
                               ((${to}::timestamptz - interval '1 second') at time zone 'Europe/London')::date,
                               interval '1 day')::date as day)
      select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(sum(l.units * l.unit_price), 0) as revenue,
             coalesce(sum(l.units), 0)::int as units
      from days d left join l on l.day = d.day
      group by d.day order by d.day`,
    sql<{ n: number }[]>`
      select count(*)::int as n from public.ledger_events e
      where e.workspace_id = ${workspaceId} and e.kind = 'sale' and e.occurred_at >= ${from} and e.occurred_at < ${to}
        and exists (
          select 1 from public.push_jobs j
          where j.workspace_id = e.workspace_id and j.ledger_seq = e.seq
            and (j.kind = 'delist' or (j.kind = 'stock' and (j.desired->>'quantity')::int = 0)))`,
  ]);

  const t = totals[0];
  return {
    revenueMinor: Number(t?.revenue ?? 0),
    orders: t?.orders ?? 0,
    units: t?.units ?? 0,
    byMarketplace: byMarketplace.map((r) => ({
      channel: r.channel ?? "unknown",
      revenueMinor: Number(r.revenue),
      orders: r.orders,
      units: r.units,
    })),
    bestSellers: bestSellers.map((r) => ({
      productId: r.product_id,
      title: r.title ?? "Unknown product",
      units: r.units,
      revenueMinor: Number(r.revenue),
    })),
    daily: daily.map((r) => ({ day: r.day, revenueMinor: Number(r.revenue), units: r.units })),
    overSellsPrevented: prevented[0]?.n ?? 0,
  };
}

/**
 * Orders whose buyer asked to cancel and the marketplace has not confirmed yet (no cancellation in
 * the ledger for that line): the seller should not post them. Last 5 days: past the ship-by date a
 * request Amazon turned down is moot.
 */
export async function pendingCancelRequests(
  workspaceId: string,
): Promise<{ channel: string; accountId: string; orderId: string; line: string; title: string | null; at: string }[]> {
  const rows = await db()<
    { channel: string; account_id: string; order_id: string; line: string; title: string | null; at: Date }[]
  >`
    select a.channel, a.id as account_id, l.context->>'cancel_requested_order' as order_id,
           l.context->>'cancel_requested_line' as line,
           p.title, l.created_at as at
    from public.activity_log l
    join public.channel_accounts a on a.id = l.channel_account_id and a.deleted_at is null
    left join public.skus s on s.id = l.sku_id
    left join public.products p on p.id = s.product_id
    where l.workspace_id = ${workspaceId} and l.context ? 'cancel_requested_line'
      and not exists (
        select 1 from public.activity_log d
        where d.workspace_id = l.workspace_id and d.channel_account_id = l.channel_account_id
          and d.context->>'cancel_confirmed_line' = l.context->>'cancel_requested_line')
      and l.created_at > now() - interval '5 days'
      and not exists (
        select 1 from public.ledger_events c
        where c.workspace_id = l.workspace_id and c.kind = 'cancellation'
          and c.metadata->>'external_line_id' = l.context->>'cancel_requested_line')
    order by l.created_at desc limit 20`;
  return rows.map((r) => ({
    channel: r.channel,
    accountId: r.account_id,
    orderId: r.order_id,
    line: r.line,
    title: r.title,
    at: r.at.toISOString(),
  }));
}

/**
 * The seller says a buyer's cancel request is dealt with (cancelled on the marketplace, or the
 * marketplace turned it down), so its banner goes. Stock is untouched: a confirmed cancellation that
 * arrives later still puts it back. False when there was no such open request.
 */
export async function settleCancelRequest(
  workspaceId: string,
  line: string,
  by: { userId: string; email: string | null },
): Promise<boolean> {
  const open = (await pendingCancelRequests(workspaceId)).find((r) => r.line === line);
  if (!open) return false;
  await logActivity({
    workspaceId,
    channelAccountId: open.accountId,
    actorUserId: by.userId,
    message: `${by.email ?? "Someone"} marked the cancel request on order ${open.orderId} as dealt with.`,
    context: { cancel_confirmed_line: line },
  });
  return true;
}

/** Items at or below this many in stock that are listed somewhere, for the weekly email. */
export async function lowStock(
  workspaceId: string,
  atOrBelow = 1,
  limit = 5,
): Promise<{ title: string; onHand: number }[]> {
  const rows = await db()<{ title: string; on_hand: number }[]>`
    select p.title, st.on_hand from public.sku_stock st
    join public.skus s on s.id = st.sku_id join public.products p on p.id = s.product_id
    where st.workspace_id = ${workspaceId} and st.on_hand <= ${atOrBelow} and st.on_hand >= 0 and p.deleted_at is null and p.status <> 'archived'
      and exists (select 1 from public.channel_listings l where l.sku_id = s.id and l.managed and l.status = 'active')
    order by st.on_hand, p.title limit ${limit}`;
  return rows.map((r) => ({ title: r.title, onHand: r.on_hand }));
}
