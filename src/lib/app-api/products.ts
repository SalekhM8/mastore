import type { ListedOn, ProductResponse, ProductRow, ProductsResponse, RemovedResponse } from "@/contract/app-v1";
import { removedProducts, searchProductIds } from "@/db/catalogue";
import { db } from "@/db/client";
import { ITEM_TYPE_HELP, ITEM_TYPE_LABEL } from "@/domain/catalogue/item-type";
import { channelName } from "@/domain/channels/names";
import type { Channel, ItemType } from "@/domain/channels/types";
import { bufferFor, holdBackNote } from "@/domain/ledger/buffer";
import {
  canEnd,
  failureReason,
  isLive,
  isShownOnProduct,
  type ListingReview,
  listingBadge,
  listingDot,
  listingStatusWords,
  marketplaceWaiting,
  stockStatus,
} from "@/domain/listings/status";
import { waitingCount } from "@/lib/operations/review";
import { ukDate } from "@/lib/time";

/** The phone loads this many at a time as the list scrolls. A reload asks for up to MAX_BATCH at once. */
export const BATCH = 50;
export const MAX_BATCH = 200;

export interface ProductsQuery {
  q: string;
  stock: "in" | "low" | "out" | null;
  /** `on:<account id>` or `off:<account id>`, as on the web. */
  market: string | null;
  offset: number;
  limit: number;
}

/** The query string, read the way the web reads its own (src/app/app/catalogue/page.tsx). */
export function productsQuery(url: URL): ProductsQuery {
  const p = url.searchParams;
  const stock = p.get("stock");
  const offset = Number.parseInt(p.get("offset") ?? "0", 10);
  const limit = Number.parseInt(p.get("limit") ?? String(BATCH), 10);
  return {
    q: (p.get("q") ?? "").slice(0, 100),
    stock: stock === "in" || stock === "low" || stock === "out" ? stock : null,
    market: p.get("market"),
    offset: Number.isFinite(offset) ? Math.max(0, Math.min(offset, 1_000_000)) : 0,
    limit: Number.isFinite(limit) ? Math.max(1, Math.min(limit, MAX_BATCH)) : BATCH,
  };
}

/** Products, with the web's search and filters and the same order (newest change first). */
export async function productsFor(workspaceId: string, query: ProductsQuery): Promise<ProductsResponse> {
  const sql = db();
  const [accounts, toCheck] = await Promise.all([
    sql<{ id: string; channel: string; display_name: string }[]>`
      select id, channel, display_name from public.channel_accounts
      where workspace_id = ${workspaceId} and deleted_at is null
      order by created_at`,
    waitingCount(workspaceId),
  ]);
  const market = query.market ? /^(on|off):([0-9a-f-]{36})$/.exec(query.market) : null;
  // A marketplace filter counts only for one of the workspace's own marketplaces.
  const account = market && accounts.some((a) => a.id === market[2]) ? market[2] : null;
  const found = await searchProductIds(workspaceId, {
    ...(query.q.trim() ? { q: query.q } : {}),
    ...(query.stock ? { stock: query.stock } : {}),
    ...(account ? { account: { id: account, listed: market?.[1] === "on" } } : {}),
    page: 1,
    pageSize: query.limit,
    offset: query.offset,
  });

  const rows = found.ids.length
    ? await sql<
        {
          id: string;
          title: string;
          item_type: string;
          base_price_minor: string;
          sku_id: string | null;
          sku: string | null;
          on_hand: number;
          photo: string | null;
        }[]
      >`
        select p.id, p.title, p.item_type, p.base_price_minor, sk.id as sku_id, sk.sku,
               coalesce(st.on_hand, 0)::int as on_hand,
               (select ph.storage_path from public.product_photos ph
                 where ph.product_id = p.id order by ph.position limit 1) as photo
        from public.products p
        left join public.skus sk on sk.product_id = p.id and sk.deleted_at is null
        left join public.sku_stock st on st.sku_id = sk.id
        where p.workspace_id = ${workspaceId} and p.id = any(${found.ids}::uuid[])`
    : [];
  const skuIds = rows.flatMap((r) => (r.sku_id ? [r.sku_id] : []));
  const listings = skuIds.length
    ? await sql<
        { id: string; sku_id: string; status: string; managed: boolean; external_listing_id: string; channel: string }[]
      >`
        select cl.id, cl.sku_id, cl.status, cl.managed, cl.external_listing_id, ca.channel
        from public.channel_listings cl
        join public.channel_accounts ca on ca.id = cl.channel_account_id and ca.deleted_at is null
        where cl.workspace_id = ${workspaceId} and cl.sku_id = any(${skuIds}::uuid[])
        order by cl.created_at`
    : [];

  const items: ProductRow[] = found.ids.flatMap((id) => {
    // A product has one SKU; keep the search's order and its first row.
    const r = rows.find((x) => x.id === id);
    if (!r) return [];
    return [
      {
        id: r.id,
        title: r.title,
        sku: r.sku,
        onHand: r.on_hand,
        priceMinor: Number(r.base_price_minor),
        photo: r.photo,
        stock: stockStatus(r.on_hand, r.item_type),
        listings: listings
          .filter((l) => l.sku_id === r.sku_id)
          .map((l) => ({
            id: l.id,
            channel: l.channel,
            channelName: channelName(l.channel),
            words: listingStatusWords(l.managed, l.status),
            dot: listingDot(l.managed, l.status),
            canEnd: canEnd(l),
          })),
      },
    ];
  });
  const end = query.offset + found.ids.length;
  return {
    total: found.total,
    items,
    next: found.ids.length === query.limit && end < found.total ? end : null,
    accounts: accounts.map((a) => ({
      id: a.id,
      channel: a.channel,
      channelName: channelName(a.channel),
      name: a.display_name,
    })),
    importedToCheck: toCheck,
  };
}

export async function removedFor(workspaceId: string): Promise<RemovedResponse> {
  const rows = await removedProducts(workspaceId);
  return { items: rows.map((r) => ({ id: r.id, title: r.title, sku: r.sku, removed: ukDate(r.removed_at) })) };
}

const OWN_FIELDS = ["title", "price", "description"] as const;

/** One product as the web's product page shows it, or null when it isn't the workspace's (or was removed). */
export async function productFor(workspaceId: string, productId: string): Promise<ProductResponse | null> {
  const sql = db();
  const [p] = await sql<
    {
      id: string;
      title: string;
      description: string | null;
      brand: string | null;
      condition: string | null;
      item_type: ItemType;
      base_price_minor: string;
      cost_minor: string | null;
      created_at: Date;
      attributes: Record<string, unknown> | null;
      sku_id: string | null;
      sku: string | null;
      barcode: string | null;
      on_hand: number;
    }[]
  >`
    select p.id, p.title, p.description, p.brand, p.condition, p.item_type, p.base_price_minor, p.cost_minor,
           p.created_at, p.attributes, sk.id as sku_id, sk.sku, sk.barcode, coalesce(st.on_hand, 0)::int as on_hand
    from public.products p
    left join public.skus sk on sk.product_id = p.id and sk.deleted_at is null
    left join public.sku_stock st on st.sku_id = sk.id
    where p.workspace_id = ${workspaceId} and p.id = ${productId} and p.deleted_at is null
    order by sk.created_at
    limit 1`;
  if (!p) return null;

  const [photos, listings] = await Promise.all([
    sql<{ storage_path: string }[]>`
      select storage_path from public.product_photos
      where product_id = ${p.id} order by position`,
    p.sku_id
      ? sql<
          {
            id: string;
            status: string;
            managed: boolean;
            external_listing_id: string;
            external_ids: Record<string, string> | null;
            pushed_quantity: number | null;
            last_error: unknown;
            channel_account_id: string;
            price_minor: string | null;
            title_snapshot: string | null;
            own_fields: string[] | null;
            review: ListingReview | null;
            channel: Channel;
            display_name: string;
            defaults: Record<string, unknown> | null;
          }[]
        >`
          select cl.id, cl.status, cl.managed, cl.external_listing_id, cl.external_ids, cl.pushed_quantity,
                 cl.last_error, cl.channel_account_id, cl.price_minor, cl.title_snapshot, cl.own_fields,
                 cl.channel_payload->'review' as review,
                 ca.channel, ca.display_name, ca.account_settings->'defaults' as defaults
          from public.channel_listings cl
          join public.channel_accounts ca on ca.id = cl.channel_account_id and ca.deleted_at is null
          where cl.workspace_id = ${workspaceId} and cl.sku_id = ${p.sku_id}
          order by cl.created_at`
      : Promise.resolve([]),
  ]);

  const book = p.attributes?.book as { title?: string; author?: string } | undefined;
  const listedOn: ListedOn[] = listings.filter(isShownOnProduct).map((l) => {
    const shop = channelName(l.channel);
    const live = isLive(l);
    // A shop that applies stock slowly is shown a few fewer, so the last unit can't sell twice.
    const hold =
      l.managed && live
        ? holdBackNote(p.on_hand, bufferFor(l.channel, l.defaults ?? undefined), p.item_type, shop)
        : null;
    const review = l.status === "active" ? l.review : null;
    const waiting =
      review?.state === "processing"
        ? marketplaceWaiting(
            shop,
            review.checked_at,
            l.channel === "amazon"
              ? `SKU ${l.external_listing_id}${l.external_ids?.asin ? `, ASIN ${l.external_ids.asin}` : ""}`
              : `listing ${l.external_listing_id}`,
          )
        : null;
    const own = (l.own_fields ?? []).filter((f): f is (typeof OWN_FIELDS)[number] =>
      (OWN_FIELDS as readonly string[]).includes(f),
    );
    return {
      id: l.id,
      accountId: l.channel_account_id,
      channel: l.channel,
      channelName: shop,
      accountName: l.display_name,
      managed: l.managed,
      status: l.status,
      badge: listingBadge({ ...l, review }, shop),
      priceMinor: l.price_minor === null ? null : Number(l.price_minor),
      shows: l.managed && live && l.pushed_quantity !== null && !hold ? l.pushed_quantity : null,
      holdBack: hold?.text ?? null,
      failure:
        l.status === "error"
          ? (failureReason(l.last_error) ?? `${shop} did not accept the last change, and did not say why.`)
          : null,
      notSynced: l.managed
        ? null
        : `Already on ${shop} before Mastore. Syncing it sets its stock to ${p.on_hand} and keeps it in step from then on.`,
      problem:
        review?.state === "problem" && review.message
          ? { message: review.message, action: review.action ?? null }
          : waiting?.stuck
            ? { message: waiting.text, action: null }
            : null,
      waiting: waiting && !waiting.stuck ? waiting.text : null,
      ownTitle: own.includes("title") && l.title_snapshot ? l.title_snapshot : null,
      title: l.title_snapshot,
      own: l.managed ? own : [],
      canChangeOwn: l.managed && live,
      titleFixed: l.channel === "amazon",
      canEnd: canEnd(l),
      canRetry: l.status === "error",
    };
  });

  return {
    id: p.id,
    title: p.title,
    sku: p.sku,
    barcode: p.barcode,
    barcodeFound: p.barcode && book?.title ? `${book.title}${book.author ? ` by ${book.author}` : ""}` : null,
    description: p.description ?? "",
    brand: p.brand,
    condition: p.condition ? p.condition.replaceAll("_", " ") : null,
    itemType: p.item_type,
    itemTypeLabel: ITEM_TYPE_LABEL[p.item_type] ?? p.item_type,
    itemTypeHelp: ITEM_TYPE_HELP[p.item_type] ?? "",
    added: ukDate(p.created_at),
    onHand: p.on_hand,
    priceMinor: Number(p.base_price_minor),
    costMinor: p.cost_minor === null ? null : Number(p.cost_minor),
    photos: photos.map((x) => x.storage_path),
    listedOn,
    publishing: listings.some((l) => l.status === "pending"),
  };
}
