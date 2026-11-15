import { db, json } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import { manageImportedListings } from "@/db/listings";
import { logActivity } from "@/db/ops";
import { enqueueStockJob } from "@/db/push-jobs";
import { type MatchReason, STRONG, suggestMatches } from "@/domain/catalogue/matching";
import type { ItemType } from "@/domain/channels/types";
import { manualKey } from "@/domain/ledger/idempotency";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { requestPushesOrRun } from "@/jobs/push";
import { counted } from "@/lib/usage";
import { type Actor, OperationError, switchToStockedIfMore } from "./catalogue";

/**
 * The check after an import: listings that were already on a marketplace wait here until the seller
 * confirms which ones are the same item, and the real stock for those. Confirming merges the chosen
 * ones into one product, remembers the "different items" answers, and starts syncing every waiting
 * listing. Listings Mastore published itself never wait here.
 */

export interface ReviewListing {
  readonly marketplace: string;
  readonly channel: string;
  readonly shop: string;
  readonly priceMinor: number | null;
  readonly quantity: number | null;
}

export interface ReviewProduct {
  readonly productId: string;
  readonly title: string;
  readonly photo: string | null;
  readonly barcode: string | null;
  readonly sku: string;
  readonly onHand: number;
  readonly listings: readonly ReviewListing[];
}

export interface ReviewGroup {
  /** "sku": already linked by the seller's own SKU, only the stock needs confirming. */
  readonly reason: MatchReason | "sku";
  readonly strong: boolean;
  readonly products: readonly ReviewProduct[];
  /** The safe stock to suggest: the lowest count any of its marketplaces shows. */
  readonly suggestedStock: number;
}

export interface Review {
  /** Listings waiting before they sync. */
  readonly waiting: number;
  readonly marketplaces: readonly string[];
  readonly groups: readonly ReviewGroup[];
}

interface Row {
  product_id: string;
  title: string;
  barcode: string | null;
  sku: string;
  on_hand: number | null;
  attributes: Record<string, unknown>;
  photo: string | null;
  account_id: string;
  channel: string;
  shop: string;
  managed: boolean;
  price_minor: string | null;
  remote_quantity: number | null;
}

export async function waitingCount(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from public.channel_listings l
    join public.channel_accounts a on a.id = l.channel_account_id
    join public.skus s on s.id = l.sku_id and s.deleted_at is null
    join public.products p on p.id = s.product_id and p.deleted_at is null
    where l.workspace_id = ${workspaceId} and not l.managed
      and l.status = 'active' and a.deleted_at is null`;
  return rows[0]?.n ?? 0;
}

async function rows(workspaceId: string): Promise<Row[]> {
  return db()<Row[]>`
    select p.id as product_id, p.title, s.barcode, s.sku, st.on_hand, p.attributes,
           (select ph.storage_path from public.product_photos ph where ph.product_id = p.id order by ph.position limit 1) as photo,
           l.channel_account_id as account_id, a.channel, a.display_name as shop, l.managed, l.price_minor, l.remote_quantity
    from public.channel_listings l
    join public.channel_accounts a on a.id = l.channel_account_id and a.deleted_at is null
    join public.skus s on s.id = l.sku_id and s.deleted_at is null
    join public.products p on p.id = s.product_id and p.deleted_at is null
    left join public.sku_stock st on st.sku_id = s.id
    where l.workspace_id = ${workspaceId} and l.status in ('active', 'pending')`;
}

function toProducts(
  list: Row[],
): Map<string, ReviewProduct & { accountIds: string[]; waiting: boolean; notSameAs: string[] }> {
  const out = new Map<string, ReviewProduct & { accountIds: string[]; waiting: boolean; notSameAs: string[] }>();
  for (const r of list) {
    const label = CHANNEL_LABEL[r.channel as keyof typeof CHANNEL_LABEL] ?? r.channel;
    const listing: ReviewListing = {
      marketplace: label,
      channel: r.channel,
      shop: r.shop,
      priceMinor: r.price_minor === null ? null : Number(r.price_minor),
      quantity: r.remote_quantity,
    };
    const p = out.get(r.product_id);
    const notSame = Array.isArray(r.attributes.not_same_as)
      ? (r.attributes.not_same_as as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    if (p) {
      out.set(r.product_id, {
        ...p,
        listings: [...p.listings, listing],
        accountIds: [...p.accountIds, r.account_id],
        waiting: p.waiting || !r.managed,
      });
    } else {
      out.set(r.product_id, {
        productId: r.product_id,
        title: r.title,
        photo: r.photo,
        barcode: r.barcode,
        sku: r.sku,
        onHand: r.on_hand ?? 0,
        listings: [listing],
        accountIds: [r.account_id],
        waiting: !r.managed,
        notSameAs: notSame,
      });
    }
  }
  return out;
}

function safeStock(products: readonly ReviewProduct[]): number {
  const counts = products.flatMap((p) => p.listings.map((l) => l.quantity ?? p.onHand));
  return Math.max(0, Math.min(...counts));
}

export async function loadReview(workspaceId: string): Promise<Review> {
  const all = toProducts(await rows(workspaceId));
  const waiting = await waitingCount(workspaceId);
  const products = [...all.values()];
  const strip = ({ accountIds: _a, waiting: _w, notSameAs: _n, ...p }: (typeof products)[number]): ReviewProduct => p;

  // Already one product on several marketplaces (the seller's SKU matched): only the stock needs a yes.
  const skuGroups: ReviewGroup[] = products
    .filter((p) => p.waiting && new Set(p.accountIds).size > 1)
    .map((p) => ({ reason: "sku", strong: true, products: [strip(p)], suggestedStock: safeStock([p]) }));

  const suggested = suggestMatches(
    products
      .filter((p) => new Set(p.accountIds).size === 1)
      .map((p) => ({
        productId: p.productId,
        accountIds: p.accountIds,
        title: p.title,
        barcode: p.barcode,
        notSameAs: p.notSameAs,
      })),
  )
    .filter((g) => g.productIds.some((id) => all.get(id)?.waiting))
    .map((g): ReviewGroup => {
      const ps = g.productIds.map((id) => all.get(id)).filter((p): p is (typeof products)[number] => Boolean(p));
      return {
        reason: g.reason,
        strong: g.reason === "barcode" || g.score >= STRONG,
        products: ps.map(strip),
        suggestedStock: safeStock(ps),
      };
    });

  const marketplaces = [
    ...new Set(products.filter((p) => p.waiting).flatMap((p) => p.listings.map((l) => l.marketplace))),
  ];
  return { waiting, marketplaces, groups: [...skuGroups, ...suggested] };
}

export interface ReviewDecision {
  readonly productIds: readonly string[];
  readonly merge: boolean;
  readonly stock: number;
}

/** Merge `others` into `keep`: their listings, and anything `keep` is missing. Others are archived. */
async function mergeInto(workspaceId: string, keepId: string, otherIds: readonly string[]): Promise<void> {
  const sql = db();
  await sql.begin(async (tx) => {
    const [keep] = await tx<{ sku_id: string }[]>`
      select s.id as sku_id from public.skus s join public.products p on p.id = s.product_id
      where p.id = ${keepId} and p.workspace_id = ${workspaceId} and s.deleted_at is null limit 1`;
    if (!keep) throw new OperationError("A product in that match was not found.");
    for (const otherId of otherIds) {
      const [other] = await tx<{ sku_id: string }[]>`
        select s.id as sku_id from public.skus s join public.products p on p.id = s.product_id
        where p.id = ${otherId} and p.workspace_id = ${workspaceId} and s.deleted_at is null limit 1`;
      if (!other) throw new OperationError("A product in that match was not found.");
      await tx`update public.channel_listings set sku_id = ${keep.sku_id} where sku_id = ${other.sku_id}`;
      await tx`
        update public.product_photos set product_id = ${keepId}
        where product_id = ${otherId} and not exists (select 1 from public.product_photos k where k.product_id = ${keepId})`;
      await tx`
        update public.products k set
          description = case when k.description = '' then o.description else k.description end,
          brand = coalesce(k.brand, o.brand),
          cost_minor = coalesce(k.cost_minor, o.cost_minor)
        from public.products o where k.id = ${keepId} and o.id = ${otherId}`;
      await tx`
        update public.skus k set barcode = coalesce(k.barcode, o.barcode)
        from public.skus o where k.id = ${keep.sku_id} and o.id = ${other.sku_id}`;
      await tx`update public.products set status = 'archived', deleted_at = now() where id = ${otherId}`;
      await tx`update public.skus set deleted_at = now() where id = ${other.sku_id}`;
    }
  });
}

/**
 * Set a product's stock to the confirmed number and make every live listing show it. A one-off item
 * confirmed at more than 1 becomes stocked first (madeStocked).
 */
async function confirmStock(
  actor: Actor,
  productId: string,
  stock: number,
): Promise<{ jobs: string[]; madeStocked: boolean }> {
  const sql = db();
  const [t] = await sql<{ item_type: ItemType }[]>`
    select item_type from public.products where id = ${productId} and workspace_id = ${actor.workspaceId}`;
  const madeStocked = t ? await switchToStockedIfMore(actor, productId, t.item_type, stock) : false;
  const [p] = await sql<{ sku_id: string; on_hand: number | null; last_event_seq: string | null }[]>`
    select s.id as sku_id, st.on_hand, st.last_event_seq from public.skus s
    left join public.sku_stock st on st.sku_id = s.id
    where s.product_id = ${productId} and s.deleted_at is null limit 1`;
  if (!p) return { jobs: [], madeStocked };
  const delta = stock - (p.on_hand ?? 0);
  if (delta !== 0) {
    const r = await applyLedgerEvent({
      workspaceId: actor.workspaceId,
      skuId: p.sku_id,
      kind: delta > 0 ? "restock" : "manual_adjust",
      quantityDelta: delta,
      idempotencyKey: manualKey({
        userId: actor.userId,
        skuId: p.sku_id,
        action: delta > 0 ? "restock" : "adjust",
        clientId: `review-${Date.now()}`,
      }),
      actor: `user:${actor.userId}`,
      metadata: { reason: "confirmed after import", set_to: stock },
    });
    return { jobs: [...r.job_ids], madeStocked };
  }
  // Stock already right in Mastore: bring any marketplace that shows a different number into line.
  const off = await sql<{ id: string; channel_account_id: string }[]>`
    select id, channel_account_id from public.channel_listings
    where sku_id = ${p.sku_id} and managed and status = 'active' and remote_quantity is distinct from ${stock}`;
  const jobs: string[] = [];
  for (const l of off) {
    jobs.push(
      await enqueueStockJob({
        workspaceId: actor.workspaceId,
        channelAccountId: l.channel_account_id,
        channelListingId: l.id,
        quantity: stock,
        ledgerSeq: Number(p.last_event_seq ?? 0),
        priority: 0,
      }),
    );
  }
  return { jobs, madeStocked };
}

async function applyReviewInner(
  actor: Actor,
  decisions: readonly ReviewDecision[],
): Promise<{ merged: number; keptApart: number; syncing: number; madeStocked: number }> {
  const all = toProducts(await rows(actor.workspaceId));
  let merged = 0;
  let keptApart = 0;
  const confirm: { productId: string; stock: number }[] = [];

  for (const d of decisions) {
    const ps = d.productIds.map((id) => all.get(id));
    if (ps.some((p) => !p))
      throw new OperationError("Something changed since this page loaded. Reload and check again.");
    const products = ps as NonNullable<(typeof ps)[number]>[];
    const stock = Math.max(0, Math.min(100000, Math.round(d.stock)));
    if (products.length === 1) {
      confirm.push({ productId: products[0]?.productId as string, stock });
      continue;
    }
    if (!d.merge) {
      for (const p of products) {
        const others = products.filter((o) => o.productId !== p.productId).map((o) => o.productId);
        await db()`
          update public.products set attributes = attributes || ${json(db(), { not_same_as: [...new Set([...p.notSameAs, ...others])] })}
          where id = ${p.productId} and workspace_id = ${actor.workspaceId}`;
      }
      keptApart++;
      continue;
    }
    const accounts = products.flatMap((p) => p.accountIds);
    if (new Set(accounts).size !== accounts.length) {
      throw new OperationError("Two of those listings are on the same marketplace account, so they can't be merged.");
    }
    // Keep the product Mastore already manages, else the one with the most detail.
    const keep =
      products.find((p) => !p.waiting) ??
      [...products].sort((a, b) => Number(Boolean(b.photo)) - Number(Boolean(a.photo)))[0];
    if (!keep) continue;
    await mergeInto(
      actor.workspaceId,
      keep.productId,
      products.filter((p) => p.productId !== keep.productId).map((p) => p.productId),
    );
    confirm.push({ productId: keep.productId, stock });
    merged++;
  }

  const accountIds = await db()<{ id: string }[]>`
    select id from public.channel_accounts where workspace_id = ${actor.workspaceId} and deleted_at is null`;
  let syncing = 0;
  for (const a of accountIds) syncing += await manageImportedListings(actor.workspaceId, a.id);

  const jobs: string[] = [];
  let madeStocked = 0;
  for (const c of confirm) {
    const r = await confirmStock(actor, c.productId, c.stock);
    jobs.push(...r.jobs);
    if (r.madeStocked) madeStocked++;
  }
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    message: `Imported listings checked: ${merged} merged into one product each, ${keptApart} kept as separate items. Mastore now keeps ${syncing} more listing${syncing === 1 ? "" : "s"} in sync.`,
  });
  await requestPushesOrRun(jobs);
  return { merged, keptApart, syncing, madeStocked };
}

/** applyReview as the app calls it: run as written above, and counted once with how it ended. */
export function applyReview(actor: Actor, decisions: readonly ReviewDecision[]) {
  return counted(
    actor,
    "imported_listings_confirmed",
    () => applyReviewInner(actor, decisions),
    (r) => ({ decisions: decisions.length, merged: r.merged, kept_apart: r.keptApart, syncing: r.syncing }),
  );
}
