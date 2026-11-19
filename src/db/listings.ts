import type { ListingRef } from "@/connectors/contract";
import type { ItemType } from "@/domain/channels/types";
import { db, json } from "./client";

export interface ChannelListingRow {
  id: string;
  /** Per-channel extras; `review` holds a marketplace's check of a new listing. */
  channel_payload?: Record<string, unknown> | null;
  workspace_id: string;
  channel_account_id: string;
  sku_id: string | null;
  external_listing_id: string;
  external_ids: Record<string, string>;
  listing_model: "inventory" | "trading" | null;
  status: "draft" | "pending" | "active" | "ended" | "error" | "unmanaged";
  managed: boolean;
  desired_quantity: number;
  pushed_quantity: number | null;
  remote_quantity: number | null;
  applied_ledger_seq: string;
  title_snapshot: string | null;
  /** Last price Mastore sent or saw on the marketplace, in pence. */
  price_minor: string | null;
  /** Fields this listing keeps as its own (title, price, description); Mastore edits skip them. */
  own_fields: string[];
}

export async function getListing(id: string): Promise<ChannelListingRow | null> {
  const rows = await db()<ChannelListingRow[]>`select * from public.channel_listings where id = ${id}`;
  return rows[0] ?? null;
}

export async function findListingByExternalId(
  channelAccountId: string,
  externalListingId: string,
): Promise<ChannelListingRow | null> {
  const rows = await db()<ChannelListingRow[]>`
    select * from public.channel_listings where channel_account_id = ${channelAccountId} and external_listing_id = ${externalListingId}`;
  return rows[0] ?? null;
}

export function toListingRef(row: ChannelListingRow): ListingRef {
  return {
    channelListingId: row.id,
    externalListingId: row.external_listing_id,
    externalIds: row.external_ids,
    ...(row.listing_model ? { listingModel: row.listing_model } : {}),
  };
}

/**
 * Record a successful push. Only advances if this push is newer than what was last applied,
 * so an older in-flight push that lands late never overwrites a newer one.
 */
export async function recordPushApplied(input: {
  listingId: string;
  ledgerSeq: number;
  quantity: number;
  kind: "stock" | "delist" | "price" | "relist" | "listing_create" | "listing_update";
}): Promise<boolean> {
  const status = input.kind === "delist" ? "ended" : input.kind === "relist" ? "active" : null;
  const rows = await db()<{ id: string }[]>`
    update public.channel_listings
    set applied_ledger_seq = ${input.ledgerSeq}, pushed_quantity = ${input.quantity}, pushed_at = now(), last_error = null,
        -- A later successful push clears an earlier failure: the listing is live again.
        status = coalesce(${status}, case when status = 'error' then 'active' else status end)
    where id = ${input.listingId} and applied_ledger_seq <= ${input.ledgerSeq}
    returning id`;
  return rows.length > 0;
}

export async function setListingError(listingId: string, error: unknown): Promise<void> {
  const sql = db();
  await sql`update public.channel_listings set status = 'error', last_error = ${json(sql, error as never)} where id = ${listingId}`;
}

export async function recordRemoteQuantity(listingId: string, quantity: number): Promise<void> {
  await db()`update public.channel_listings set remote_quantity = ${quantity}, remote_checked_at = now() where id = ${listingId}`;
}

export async function listManagedListings(
  channelAccountId: string,
): Promise<(ChannelListingRow & { on_hand: number; last_event_seq: string; item_type: "unique" | "stocked" })[]> {
  return db()<(ChannelListingRow & { on_hand: number; last_event_seq: string; item_type: "unique" | "stocked" })[]>`
    select cl.*, coalesce(ss.on_hand, 0) as on_hand, coalesce(ss.last_event_seq, 0) as last_event_seq, p.item_type
    from public.channel_listings cl
    join public.skus s on s.id = cl.sku_id
    join public.products p on p.id = s.product_id
    left join public.sku_stock ss on ss.sku_id = cl.sku_id
    where cl.channel_account_id = ${channelAccountId} and cl.managed and cl.status in ('active','pending')`;
}

/**
 * After following a quantity change made on the channel itself: that listing already shows the new
 * number, so record it as pushed and desired at the ledger event that recorded it.
 */
export async function recordChannelEditFollowed(
  listingId: string,
  quantity: number,
  eventSeq: number,
  /** The real count, when the shop holds some back (it shows fewer than Mastore has). */
  realOnHand: number = quantity,
): Promise<void> {
  await db()`
    update public.channel_listings
    set desired_quantity = ${realOnHand}, pushed_quantity = ${quantity}, remote_quantity = ${quantity},
        remote_checked_at = now(), applied_ledger_seq = greatest(applied_ledger_seq, ${eventSeq})
    where id = ${listingId}`;
}

/** This shop's live listings for a SKU: where a sale or cancellation the shop reported came from. */
export async function listingsForSkuOnAccount(channelAccountId: string, skuId: string): Promise<ChannelListingRow[]> {
  return db()<ChannelListingRow[]>`
    select * from public.channel_listings
    where channel_account_id = ${channelAccountId} and sku_id = ${skuId} and managed and status in ('active','pending')`;
}

/**
 * A sale's own shop already took the sale off its count, so nothing is sent there: record that
 * listing as up to date with the sale, or the listing check takes it for an update still on its way
 * and stops watching it. False when an earlier update to it is still queued or being sent: that one
 * would land after the sale with the old count, so the caller sends the new count instead.
 */
export async function recordSaleOnOwnShop(
  listingId: string,
  eventSeq: number,
  realOnHand: number,
  shown: number,
): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    update public.channel_listings
    set desired_quantity = ${Math.max(realOnHand, 0)}, pushed_quantity = ${shown},
        applied_ledger_seq = greatest(applied_ledger_seq, ${eventSeq})
    where id = ${listingId}
      and not exists (
        select 1 from public.push_jobs j
        where j.channel_listing_id = ${listingId} and j.kind in ('stock','delist','relist')
          and j.status in ('queued','running','failed'))
    returning id`;
  return rows.length > 0;
}

/** The real count a listing should carry, for an update sent outside the ledger's fan-out. */
export async function recordDesiredQuantity(listingId: string, onHand: number): Promise<void> {
  await db()`update public.channel_listings set desired_quantity = ${Math.max(onHand, 0)} where id = ${listingId}`;
}

/** Stocked or one-off: decides whether a shop's hold-back applies. */
export async function itemTypeForSku(skuId: string): Promise<ItemType> {
  const rows = await db()<{ item_type: ItemType }[]>`
    select p.item_type from public.skus s join public.products p on p.id = s.product_id where s.id = ${skuId}`;
  return rows[0]?.item_type ?? "stocked";
}

export async function skuLastEventSeq(skuId: string): Promise<number> {
  const rows = await db()<
    { last_event_seq: string }[]
  >`select last_event_seq from public.sku_stock where sku_id = ${skuId}`;
  return Number(rows[0]?.last_event_seq ?? 0);
}

/**
 * Imported listings arrive unmanaged so nothing is pushed before the seller opts in. Turning sync on
 * for an account is that opt-in: every live listing on it that is matched to a SKU comes under
 * management, with its desired quantity taken from the ledger. Returns how many were taken over.
 */
export async function manageImportedListings(workspaceId: string, channelAccountId: string): Promise<number> {
  const rows = await db()<{ id: string }[]>`
    update public.channel_listings cl
    set managed = true,
        desired_quantity = coalesce((select ss.on_hand from public.sku_stock ss where ss.sku_id = cl.sku_id), cl.desired_quantity)
    where cl.workspace_id = ${workspaceId}
      and cl.channel_account_id = ${channelAccountId}
      and not cl.managed
      and cl.sku_id is not null
      and cl.status = 'active'
      -- A product removed in Mastore is not brought back into sync by confirming its shop.
      and exists (select 1 from public.skus s join public.products p on p.id = s.product_id
                  where s.id = cl.sku_id and s.deleted_at is null and p.deleted_at is null)
    returning cl.id`;
  return rows.length;
}

/**
 * The seller's opt-in for one imported listing, the per-listing form of manageImportedListings: it
 * comes under management with its desired quantity from the ledger. False when it is not a live,
 * unmanaged listing of this workspace.
 */
export async function manageImportedListing(workspaceId: string, listingId: string): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    update public.channel_listings cl
    set managed = true,
        desired_quantity = coalesce((select ss.on_hand from public.sku_stock ss where ss.sku_id = cl.sku_id), cl.desired_quantity)
    where cl.id = ${listingId}
      and cl.workspace_id = ${workspaceId}
      and not cl.managed
      and cl.sku_id is not null
      and cl.status = 'active'
      -- A product removed in Mastore is not brought back into sync by confirming its shop.
      and exists (select 1 from public.skus s join public.products p on p.id = s.product_id
                  where s.id = cl.sku_id and s.deleted_at is null and p.deleted_at is null)
    returning cl.id`;
  return rows.length > 0;
}

/** Listings a product change must reach: managed and live, with the account channel. */
export async function liveListingsForSku(skuId: string): Promise<(ChannelListingRow & { channel: string })[]> {
  return db()<(ChannelListingRow & { channel: string })[]>`
    select cl.*, a.channel
    from public.channel_listings cl join public.channel_accounts a on a.id = cl.channel_account_id
    where cl.sku_id = ${skuId} and cl.managed and cl.status in ('active','pending','error') and a.deleted_at is null`;
}

export async function recordListingDetails(
  listingId: string,
  details: { title?: string; priceMinor?: number },
): Promise<void> {
  await db()`
    update public.channel_listings
    set title_snapshot = coalesce(${details.title ?? null}, title_snapshot),
        price_minor = coalesce(${details.priceMinor ?? null}, price_minor),
        last_error = null,
        status = case when status = 'error' then 'active' else status end
    where id = ${listingId}`;
}

export async function recordListingStatus(listingId: string, status: "active" | "ended"): Promise<void> {
  await db()`update public.channel_listings set status = ${status} where id = ${listingId}`;
}

/** Mark fields as this listing's own, so Mastore edits leave them alone. */
export async function addOwnFields(listingId: string, fields: readonly string[]): Promise<void> {
  if (fields.length === 0) return;
  await db()`
    update public.channel_listings
    set own_fields = (select coalesce(array_agg(distinct f order by f), '{}') from unnest(own_fields || ${fields as string[]}::text[]) f)
    where id = ${listingId}`;
}

/** The listing follows the product again for this field. */
export async function removeOwnField(listingId: string, field: string): Promise<void> {
  await db()`update public.channel_listings set own_fields = array_remove(own_fields, ${field}) where id = ${listingId}`;
}

/** What Mastore would show on this listing: the product's title, description and base price, and the shop's defaults. */
export async function mastoreValuesForListing(listingId: string): Promise<{
  title: string;
  description: string;
  basePriceMinor: number;
  accountDefaults: Record<string, unknown>;
} | null> {
  const rows = await db()<
    { title: string; description: string; base_price_minor: string; defaults: Record<string, unknown> | null }[]
  >`
    select p.title, p.description, p.base_price_minor, a.account_settings->'defaults' as defaults
    from public.channel_listings cl
    join public.skus s on s.id = cl.sku_id
    join public.products p on p.id = s.product_id
    join public.channel_accounts a on a.id = cl.channel_account_id
    where cl.id = ${listingId}`;
  const r = rows[0];
  if (!r) return null;
  return {
    title: r.title,
    description: r.description,
    basePriceMinor: Number(r.base_price_minor),
    accountDefaults: r.defaults ?? {},
  };
}

/** Listings of an account with a Mastore price or details change still queued or running. */
export async function listingsWithDetailPushPending(channelAccountId: string): Promise<Set<string>> {
  const rows = await db()<{ id: string }[]>`
    select distinct channel_listing_id as id from public.push_jobs
    where channel_account_id = ${channelAccountId} and kind in ('price','listing_update','listing_create')
      and status in ('queued','running','failed')`;
  return new Set(rows.map((r) => r.id));
}

/** Listings of this account with a stock update waiting, running or being tried again. */
export async function listingsWithStockPushPending(channelAccountId: string): Promise<Set<string>> {
  const rows = await db()<{ id: string }[]>`
    select distinct channel_listing_id as id from public.push_jobs
    where channel_account_id = ${channelAccountId} and kind in ('stock','relist','delist')
      and status in ('queued','running','failed')`;
  return new Set(rows.map((r) => r.id));
}

/** The marketplace's own check of a new listing, shown on the product until it is live. Null clears it. */
export async function recordListingReview(
  listingId: string,
  review: {
    state: "processing" | "live" | "problem";
    message?: string;
    action?: { label: string; url: string };
  } | null,
): Promise<void> {
  const sql = db();
  await sql`
    update public.channel_listings
    set channel_payload = case when ${review === null} then channel_payload - 'review'
                               else channel_payload || ${json(sql, { review: { ...review, checked_at: new Date().toISOString() } })} end
    where id = ${listingId}`;
}

/** New listings a marketplace is still processing, oldest first. */
export async function listingsInReview(): Promise<{ id: string; channel_account_id: string; channel: string }[]> {
  return db()<{ id: string; channel_account_id: string; channel: string }[]>`
    select l.id, l.channel_account_id, a.channel from public.channel_listings l
    join public.channel_accounts a on a.id = l.channel_account_id and a.deleted_at is null and a.status in ('healthy', 'degraded')
    where l.status = 'active' and l.channel_payload->'review'->>'state' in ('processing', 'problem')
      -- Brand approval can take Amazon days; a flagged listing is watched for a month.
      and l.created_at > now() - interval '30 days'
    order by l.created_at limit 100`;
}

/**
 * "Listings synced" on Dashboard and Home: live listings Mastore keeps in step, on connected shops,
 * of products that still exist. Ended, draft and failed listings, and a removed product's, don't count.
 */
export async function countSyncedListings(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from public.channel_listings l
    join public.channel_accounts a on a.id = l.channel_account_id and a.deleted_at is null
    join public.skus s on s.id = l.sku_id and s.deleted_at is null
    join public.products p on p.id = s.product_id and p.deleted_at is null
    where l.workspace_id = ${workspaceId} and l.managed and l.status = 'active'`;
  return rows[0]?.n ?? 0;
}
