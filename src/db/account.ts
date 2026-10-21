import { db, json } from "./client";

/**
 * Account settings, closing a workspace and the data export. Service connection only: every query
 * filters by a workspace id the caller took from requireWorkspace, or runs in the closure job.
 * The export carries no buyer details: order ids, items, quantities and prices only.
 */

async function mergeSettings(workspaceId: string, patch: Record<string, unknown>): Promise<void> {
  const sql = db();
  await sql`update public.workspaces set settings = settings || ${json(sql, patch)} where id = ${workspaceId}`;
}

/** Renames the workspace. The caller checks the name (1 to 80 characters) and that they own it. */
export async function renameWorkspace(workspaceId: string, name: string): Promise<void> {
  await db()`update public.workspaces set name = ${name} where id = ${workspaceId}`;
}

export async function setWeeklyEmail(workspaceId: string, on: boolean): Promise<void> {
  await mergeSettings(workspaceId, { weekly_email: on });
}

/** Set when the owner allows Claude or ChatGPT, so the AI assistants page knows one was ever connected. */
export async function markAssistantConnected(workspaceId: string, now: Date): Promise<void> {
  await mergeSettings(workspaceId, { mcp_connected_at: now.toISOString() });
}

/** True if an assistant was ever connected: the flag above, or (for older connections) the activity entry. */
export async function assistantEverConnected(workspaceId: string): Promise<boolean> {
  const rows = await db()<{ ok: boolean }[]>`
    select (w.settings ? 'mcp_connected_at') or exists (
      select 1 from public.activity_log a
      where a.workspace_id = w.id and a.message like '% was connected to Mastore by %') as ok
    from public.workspaces w where w.id = ${workspaceId}`;
  return rows[0]?.ok ?? false;
}

export async function requestClosure(workspaceId: string, now: Date): Promise<void> {
  await mergeSettings(workspaceId, { closure_requested_at: now.toISOString() });
}

export async function cancelClosure(workspaceId: string): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    update public.workspaces set settings = settings - 'closure_requested_at'
    where id = ${workspaceId} and deleted_at is null and settings ? 'closure_requested_at'
    returning id`;
  return rows.length > 0;
}

export interface ClosureRow {
  id: string;
  name: string;
  settings: Record<string, unknown>;
  stripe_subscription_id: string | null;
  owner_email: string | null;
}

/** Open workspaces with a closure request older than `before`. */
export async function closuresDue(before: Date): Promise<ClosureRow[]> {
  return db()<ClosureRow[]>`
    select w.id, w.name, w.settings, w.stripe_subscription_id,
           (select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1) as owner_email
    from public.workspaces w
    where w.deleted_at is null and w.settings ? 'closure_requested_at'
      and (w.settings->>'closure_requested_at')::timestamptz <= ${before}`;
}

export async function connectedAccountIds(workspaceId: string): Promise<string[]> {
  const rows = await db()<{ id: string }[]>`
    select id from public.channel_accounts where workspace_id = ${workspaceId} and deleted_at is null`;
  return rows.map((r) => r.id);
}

/**
 * Marks the workspace deleted: it disappears for every member, and open invites stop working.
 * Rows are kept; removing them is a separate, human-reviewed retention step.
 */
export async function softDeleteWorkspace(workspaceId: string, now: Date): Promise<boolean> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    update public.workspaces
    set deleted_at = ${now}, settings = settings || ${json(sql, { closure_completed_at: now.toISOString() })}
    where id = ${workspaceId} and deleted_at is null
    returning id`;
  if (!rows[0]) return false;
  await sql`
    update public.workspace_invites set revoked_at = ${now}
    where workspace_id = ${workspaceId} and accepted_at is null and revoked_at is null`;
  return true;
}

/** A member leaves. The owner never can this way. */
export async function leaveWorkspace(workspaceId: string, userId: string): Promise<boolean> {
  const rows = await db()<{ user_id: string }[]>`
    delete from public.workspace_members
    where workspace_id = ${workspaceId} and user_id = ${userId} and role <> 'owner'
    returning user_id`;
  return rows.length > 0;
}

export interface ProductExportRow {
  product_id: string;
  title: string;
  status: string;
  sku: string;
  barcode: string | null;
  price_minor: string;
  cost_minor: string | null;
  on_hand: number;
}

/** One row per SKU: the price is the SKU's own, else the product's. */
export async function exportProducts(workspaceId: string): Promise<ProductExportRow[]> {
  return db()<ProductExportRow[]>`
    select p.id as product_id, p.title, p.status, s.sku, s.barcode,
           coalesce(s.price_override_minor, p.base_price_minor) as price_minor,
           coalesce(s.cost_override_minor, p.cost_minor) as cost_minor,
           coalesce(st.on_hand, 0)::int as on_hand
    from public.products p
    join public.skus s on s.product_id = p.id and s.workspace_id = p.workspace_id and s.deleted_at is null
    left join public.sku_stock st on st.sku_id = s.id
    where p.workspace_id = ${workspaceId} and p.deleted_at is null
    order by p.created_at, s.sku`;
}

export interface ListingExportRow {
  channel: string;
  account: string;
  external_listing_id: string;
  sku: string | null;
  title: string | null;
  status: string;
  price_minor: string | null;
  quantity: number;
}

export async function exportListings(workspaceId: string): Promise<ListingExportRow[]> {
  return db()<ListingExportRow[]>`
    select a.channel, a.display_name as account, l.external_listing_id, s.sku,
           coalesce(l.title_snapshot, p.title) as title, l.status, l.price_minor, l.desired_quantity as quantity
    from public.channel_listings l
    join public.channel_accounts a on a.id = l.channel_account_id
    left join public.skus s on s.id = l.sku_id
    left join public.products p on p.id = s.product_id
    where l.workspace_id = ${workspaceId}
    order by a.channel, a.display_name, l.created_at`;
}

export interface SaleExportRow {
  occurred_at: Date;
  channel: string | null;
  order_id: string | null;
  sku: string;
  title: string | null;
  quantity: number;
  unit_price_minor: string;
  cancelled: boolean;
}

/** Sale lines from the ledger since `from`, with whether a cancellation for the same line followed. */
export async function exportSales(workspaceId: string, from: Date): Promise<SaleExportRow[]> {
  return db()<SaleExportRow[]>`
    select e.occurred_at, a.channel, e.metadata->>'external_order_id' as order_id, s.sku, p.title,
           (-e.quantity_delta)::int as quantity, coalesce((e.metadata->>'unit_price_minor')::bigint, 0) as unit_price_minor,
           exists (
             select 1 from public.ledger_events c
             where c.workspace_id = e.workspace_id and c.kind = 'cancellation'
               and c.source_channel_account_id is not distinct from e.source_channel_account_id
               and c.metadata->>'external_order_id' = e.metadata->>'external_order_id'
               and c.metadata->>'external_line_id' = e.metadata->>'external_line_id') as cancelled
    from public.ledger_events e
    join public.skus s on s.id = e.sku_id
    left join public.products p on p.id = s.product_id
    left join public.channel_accounts a on a.id = e.source_channel_account_id
    where e.workspace_id = ${workspaceId} and e.kind = 'sale' and e.occurred_at >= ${from}
    order by e.occurred_at`;
}
