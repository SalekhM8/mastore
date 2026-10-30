import type { RemoteListing } from "@/domain/channels/types";
import { db, json } from "./client";

/** Catalogue writes used by import. Reads for the UI go through the RLS client in the app. */

export async function findSkuByCode(
  workspaceId: string,
  sku: string,
): Promise<{ id: string; product_id: string } | null> {
  const rows = await db()<{ id: string; product_id: string }[]>`
    select id, product_id from public.skus where workspace_id = ${workspaceId} and sku = ${sku} and deleted_at is null`;
  return rows[0] ?? null;
}

/** A SKU code the seller removed from Mastore. Its SKU stays reserved so stock history keeps its name. */
export async function skuCodeRemoved(workspaceId: string, sku: string): Promise<boolean> {
  const rows = await db()`
    select 1 from public.skus where workspace_id = ${workspaceId} and sku = ${sku} and deleted_at is not null limit 1`;
  return rows.length > 0;
}

export async function createProductWithSku(input: {
  workspaceId: string;
  title: string;
  itemType: "unique" | "stocked";
  priceMinor: number;
  sku: string;
  condition?: string | null;
  attributes?: Record<string, unknown>;
}): Promise<{ productId: string; skuId: string }> {
  const sql = db();
  return sql.begin(async (tx) => {
    const [p] = await tx<{ id: string }[]>`
      insert into public.products (workspace_id, item_type, title, base_price_minor, status, condition, attributes)
      values (${input.workspaceId}, ${input.itemType}, ${input.title.slice(0, 300)}, ${input.priceMinor}, 'active',
              ${input.condition ?? null}, ${json(tx, input.attributes ?? {})})
      returning id`;
    if (!p) throw new Error("product insert returned no row");
    const [s] = await tx<{ id: string }[]>`
      insert into public.skus (workspace_id, product_id, sku) values (${input.workspaceId}, ${p.id}, ${input.sku.slice(0, 80)}) returning id`;
    if (!s) throw new Error("sku insert returned no row");
    return { productId: p.id, skuId: s.id };
  });
}

/** Insert or refresh the channel listing row for one remote listing. Never touches managed or sync flags. */
export async function upsertImportedListing(input: {
  workspaceId: string;
  channelAccountId: string;
  skuId: string;
  remote: RemoteListing;
}): Promise<{ id: string; created: boolean } | null> {
  const sql = db();
  const r = input.remote;
  const model = typeof r.externalIds.listingModel === "string" ? r.externalIds.listingModel : null;
  const status = r.status === "active" ? "active" : r.status === "ended" ? "ended" : "draft";
  // The marketplace's own review travels with the listing, so the product shows it from the first import.
  const payload = {
    ...((r.raw ?? {}) as Record<string, unknown>),
    ...(r.review ? { review: { ...r.review, checked_at: new Date().toISOString() } } : {}),
  };
  // One listing per SKU per account. A row Mastore made for this SKU under another id (a publish that
  // was retried, a product the marketplace recreated) takes the marketplace's current id, unless that
  // row is still live elsewhere on the account: then this is a second listing of the same SKU, left out.
  const [other] = await sql<{ id: string; external_listing_id: string; status: string }[]>`
    select id, external_listing_id, status from public.channel_listings
    where channel_account_id = ${input.channelAccountId} and sku_id = ${input.skuId}
      and external_listing_id <> ${r.externalListingId}`;
  if (other) {
    // A publish still in flight records the marketplace's id itself; the marketplace's notice of the
    // new product can arrive first, and must not be taken for a product the seller made there.
    if (other.status === "pending") return null;
    const stale = other.external_listing_id.startsWith("pending:") || other.status !== "active";
    if (!stale) return null;
    const [taken] = await sql<{ id: string }[]>`
      select id from public.channel_listings
      where channel_account_id = ${input.channelAccountId} and external_listing_id = ${r.externalListingId}`;
    if (taken) return null;
    await sql`update public.channel_listings set external_listing_id = ${r.externalListingId} where id = ${other.id}`;
  }
  const rows = await sql<{ id: string; created: boolean }[]>`
    insert into public.channel_listings
      (workspace_id, channel_account_id, sku_id, external_listing_id, external_ids, listing_model, status, managed,
       price_minor, desired_quantity, remote_quantity, remote_checked_at, title_snapshot, channel_payload)
    values
      (${input.workspaceId}, ${input.channelAccountId}, ${input.skuId}, ${r.externalListingId}, ${json(sql, r.externalIds)},
       ${model === "inventory" || model === "trading" ? model : null}, ${status}, false,
       ${r.price.amountMinor}, ${Math.max(r.quantity, 0)}, ${r.quantity}, now(), ${r.title.slice(0, 300)}, ${json(sql, payload)})
    on conflict (channel_account_id, external_listing_id) do update set
      sku_id = coalesce(public.channel_listings.sku_id, excluded.sku_id),
      external_ids = excluded.external_ids,
      listing_model = coalesce(excluded.listing_model, public.channel_listings.listing_model),
      status = case when public.channel_listings.managed then public.channel_listings.status else excluded.status end,
      price_minor = excluded.price_minor,
      remote_quantity = excluded.remote_quantity,
      remote_checked_at = now(),
      title_snapshot = excluded.title_snapshot,
      channel_payload = excluded.channel_payload
    returning id, (xmax = 0) as created`;
  const row = rows[0];
  if (!row) throw new Error("listing upsert returned no row");
  return row;
}

export async function setImportStatus(channelAccountId: string, status: Record<string, unknown>): Promise<void> {
  const sql = db();
  await sql`update public.channel_accounts set account_settings = account_settings || ${json(sql, { import: status })} where id = ${channelAccountId}`;
}

/** Placeholder listing row so a listing_create push job has a channel_listing to attach to. */
export async function createPendingListing(input: {
  workspaceId: string;
  channelAccountId: string;
  skuId: string;
  priceMinor: number;
  quantity: number;
  titleSnapshot: string;
}): Promise<string> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    insert into public.channel_listings
      (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, price_minor, desired_quantity, title_snapshot)
    values
      (${input.workspaceId}, ${input.channelAccountId}, ${input.skuId}, ${`pending:${crypto.randomUUID()}`}, 'pending', true,
       ${input.priceMinor}, ${input.quantity}, ${input.titleSnapshot.slice(0, 300)})
    on conflict (channel_account_id, sku_id) where sku_id is not null do update set
      -- Publishing again after a failure, or after the seller ended it there, starts over: the row shows
      -- Publishing, Mastore keeps it in sync, and the old reason is cleared.
      status = case when public.channel_listings.status in ('error','ended') then 'pending' else public.channel_listings.status end,
      -- An ended listing is gone from the marketplace: the new one gets its own id when it is created,
      -- and the old id is kept for history. A live listing whose update failed keeps its id.
      external_listing_id = case when public.channel_listings.status = 'ended' then excluded.external_listing_id
                                 else public.channel_listings.external_listing_id end,
      external_ids = case when public.channel_listings.status = 'ended' then '{}'::jsonb
                          else public.channel_listings.external_ids end,
      channel_payload = case when public.channel_listings.status = 'ended'
                             then coalesce(public.channel_listings.channel_payload, '{}'::jsonb)
                                  || jsonb_build_object('previous_listing_id', public.channel_listings.external_listing_id)
                             else public.channel_listings.channel_payload end,
      managed = public.channel_listings.managed or public.channel_listings.status in ('error','ended'),
      last_error = case when public.channel_listings.status in ('error','ended') then null else public.channel_listings.last_error end
    returning id`;
  const row = rows[0];
  if (!row) throw new Error("pending listing insert returned no row");
  return row.id;
}

/**
 * After the channel accepts the listing: record its id and mark it live. False when the listing was
 * ended in Mastore while the publish ran (its product was removed): the id is still recorded, so the
 * caller can end it on the marketplace too.
 */
export async function finalizeCreatedListing(input: {
  listingId: string;
  externalListingId: string;
  externalIds: Readonly<Record<string, string>>;
  ledgerSeq: number;
  quantity: number;
}): Promise<boolean> {
  const sql = db();
  const model = input.externalIds.listingModel;
  const ended = await sql`
    update public.channel_listings
    set external_listing_id = ${input.externalListingId}, external_ids = ${json(sql, input.externalIds)},
        listing_model = ${model === "inventory" || model === "trading" ? model : null},
        status = 'active', pushed_quantity = ${input.quantity}, pushed_at = now()
    where id = ${input.listingId} and status = 'ended'
    returning id`;
  if (ended.length) return false;
  await sql`
    update public.channel_listings
    set external_listing_id = ${input.externalListingId}, external_ids = ${json(sql, input.externalIds)},
        listing_model = ${model === "inventory" || model === "trading" ? model : null},
        status = 'active', managed = true, pushed_quantity = ${input.quantity}, pushed_at = now(),
        applied_ledger_seq = greatest(applied_ledger_seq, ${input.ledgerSeq}), last_error = null
    where id = ${input.listingId}`;
  return true;
}

export interface ProductForListing {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  brand: string | null;
  condition: string | null;
  attributes: Record<string, unknown>;
  base_price_minor: string | number;
  item_type: "unique" | "stocked";
  sku_id: string;
  sku: string;
  barcode: string | null;
  on_hand: number;
  last_event_seq: string | number;
  photo_urls: string[];
}

export async function getProductForListing(workspaceId: string, productId: string): Promise<ProductForListing | null> {
  const rows = await db()<ProductForListing[]>`
    select p.id, p.workspace_id, p.title, p.description, p.brand, p.condition, p.attributes, p.base_price_minor, p.item_type,
           s.id as sku_id, s.sku, s.barcode, coalesce(ss.on_hand, 0) as on_hand, coalesce(ss.last_event_seq, 0) as last_event_seq,
           coalesce((select array_agg(ph.storage_path order by ph.position) from public.product_photos ph where ph.product_id = p.id), '{}') as photo_urls
    from public.products p
    join public.skus s on s.product_id = p.id and s.deleted_at is null
    left join public.sku_stock ss on ss.sku_id = s.id
    where p.id = ${productId} and p.workspace_id = ${workspaceId} and p.deleted_at is null
    limit 1`;
  return rows[0] ?? null;
}

export interface ProductSearch {
  /** Matches the title, the SKU or the barcode. */
  q?: string;
  stock?: "in" | "low" | "out";
  /** A connected account id, with whether the product must be listed there or not. */
  account?: { id: string; listed: boolean };
  page: number;
  pageSize: number;
  /** Rows to skip, in place of the page's (the phone's list loads more as it scrolls). */
  offset?: number;
}

/**
 * One page of the Products list for a workspace: the matching product ids, newest change first, and
 * how many match in all. The rows themselves are read through the RLS client by the page.
 */
export async function searchProductIds(
  workspaceId: string,
  s: ProductSearch,
): Promise<{ ids: string[]; total: number }> {
  const sql = db();
  const q = s.q?.trim() ? `%${s.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const stock = s.stock ?? null;
  const accountId = s.account?.id ?? null;
  const listed = s.account?.listed ?? true;
  const rows = await sql<{ id: string; total: number }[]>`
    select p.id, count(*) over ()::int as total
    from public.products p
    left join public.skus sk on sk.product_id = p.id and sk.deleted_at is null
    left join public.sku_stock st on st.sku_id = sk.id
    where p.workspace_id = ${workspaceId} and p.deleted_at is null
      and (${q}::text is null or p.title ilike ${q} or sk.sku ilike ${q} or sk.barcode ilike ${q})
      and (${stock}::text is null
        or (${stock} = 'out' and coalesce(st.on_hand, 0) <= 0)
        or (${stock} = 'low' and p.item_type = 'stocked' and coalesce(st.on_hand, 0) between 1 and 3)
        or (${stock} = 'in' and coalesce(st.on_hand, 0) > 0
            and not (p.item_type = 'stocked' and coalesce(st.on_hand, 0) <= 3)))
      and (${accountId}::uuid is null or ${listed} = exists (
        select 1 from public.channel_listings cl
        where cl.sku_id = sk.id and cl.channel_account_id = ${accountId}::uuid and cl.status in ('active','pending')))
    order by p.updated_at desc, p.id
    limit ${s.pageSize} offset ${s.offset ?? Math.max(s.page - 1, 0) * s.pageSize}`;
  return { ids: rows.map((r) => r.id), total: rows[0]?.total ?? 0 };
}

/** Products the seller removed in the last 30 days, newest first. Merged duplicates are not listed. */
export async function removedProducts(
  workspaceId: string,
): Promise<{ id: string; title: string; sku: string | null; removed_at: string }[]> {
  return db()<{ id: string; title: string; sku: string | null; removed_at: string }[]>`
    select p.id, p.title, p.deleted_at as removed_at,
           (select s.sku from public.skus s where s.product_id = p.id order by s.deleted_at desc nulls first limit 1) as sku
    from public.products p
    where p.workspace_id = ${workspaceId} and p.deleted_at > now() - interval '30 days'
      and p.attributes ? 'removed_at'
    order by p.deleted_at desc
    limit 200`;
}

/**
 * Bring back a removed product and its SKU. Its listings stay ended and its stock stays as it was
 * (0 after removal): nothing goes back on sale until the seller says so. Null when not found.
 */
export async function restoreRemovedProduct(workspaceId: string, productId: string): Promise<{ title: string } | null> {
  const sql = db();
  return sql.begin(async (tx) => {
    const [p] = await tx<{ id: string; title: string }[]>`
      update public.products set deleted_at = null, status = 'active', attributes = attributes - 'removed_at'
      where id = ${productId} and workspace_id = ${workspaceId} and deleted_at is not null and attributes ? 'removed_at'
      returning id, title`;
    if (!p) return null;
    await tx`
      update public.skus set deleted_at = null
      where id = (select id from public.skus where product_id = ${productId} order by deleted_at desc nulls first limit 1)`;
    return { title: p.title };
  });
}
