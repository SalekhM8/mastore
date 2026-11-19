import type {
  EditProductResponse,
  LookupResponse,
  PublishManyResponse,
  SellOnPlan,
  SellOnResponse,
} from "@/contract/app-v1";
import { db } from "@/db/client";
import { isIsbn } from "@/domain/catalogue/requirements";
import { channelName } from "@/domain/channels/names";
import { isUnsynced, sellOnBadge, sellOnRow } from "@/domain/listings/sell-on";
import { type ChannelPlan, lookupIsbnFor, needsCategory, planProduct } from "@/jobs/listing-plan";
import { planAll, publishCell } from "@/lib/operations/publish-many";

/** One shop's plan as the web's Sell on row shows it (src/components/app/SellEverywhere.tsx). */
function planView(p: ChannelPlan): SellOnPlan {
  const state = { ...p, missingCount: p.missing.length, problemCount: p.problems.length };
  const row = sellOnRow(state);
  const note = isUnsynced(p)
    ? `Already listed on ${p.label} before Mastore. Mastore does not change its stock yet: start syncing it under Listed on.`
    : row.failedLive
      ? `Already listed on ${p.label}. Use Try again under Listed on.`
      : (p.unavailable ?? null);
  return {
    accountId: p.accountId,
    label: p.label,
    accountName: p.accountName,
    categoryLabel: p.categoryLabel,
    category: p.category ? { id: p.category.id, name: p.category.name } : null,
    needsCategory: needsCategory(p.channel),
    // As the web: 8 suggestions, and value lists capped (400 when only those are accepted, else 300).
    suggestions: p.suggestions.slice(0, 8).map((c) => ({ id: c.id, name: c.name })),
    canSearch: p.canSearch,
    requirements: p.requirements.map((r) => {
      const cap = r.selectionOnly ? 400 : 300;
      return {
        name: r.name,
        label: r.label ?? r.name,
        required: r.required,
        selectionOnly: Boolean(r.selectionOnly),
        values: [...(r.values ?? [])].slice(0, cap),
        valueLabels: [...(r.valueLabels ?? [])].slice(0, cap),
      };
    }),
    values: { ...p.values },
    sources: { ...p.sources },
    missing: p.missing.map((m) => m.name),
    problems: [...p.problems],
    blocker: p.blocker ? { message: p.blocker.message, action: p.blocker.action ?? null } : null,
    badge: sellOnBadge(state),
    selectable: row.selectable,
    ready: p.ready,
    note,
    done: row.live || row.pending || row.failedLive || isUnsynced(p),
    priceMinor: p.priceMinor,
    priceRule: p.priceRule,
    listingError: p.listing?.status === "error" ? (p.listing.error ?? null) : null,
  };
}

/** Sell on for one product, or null when it isn't the workspace's. Asks each marketplace live: slow. */
export async function sellOnFor(
  workspaceId: string,
  productId: string,
  isOwner: boolean,
): Promise<SellOnResponse | null> {
  const planned = await planProduct(workspaceId, productId);
  if (!planned) return null;
  return { plans: planned.plans.map(planView), isOwner };
}

/** Publish many: each product against each connected shop. */
export async function publishManyFor(workspaceId: string, ids: readonly string[]): Promise<PublishManyResponse> {
  const rows = await planAll(workspaceId, ids);
  const first = rows[0]?.plans ?? [];
  return {
    accounts: first.map((p) => ({ id: p.accountId, label: p.label, accountName: p.accountName })),
    products: rows.map((r) => ({
      id: r.id,
      title: r.title,
      cells: r.plans.map((p) => {
        const c = publishCell(p);
        return { accountId: p.accountId, text: c.text, canPublish: c.publishable };
      }),
    })),
  };
}

/** The edit form's values, as the web's edit page reads them. Null when not the workspace's. */
export async function editFor(workspaceId: string, productId: string): Promise<EditProductResponse | null> {
  const sql = db();
  const [p] = await sql<
    {
      id: string;
      title: string;
      description: string | null;
      brand: string | null;
      condition: string | null;
      item_type: "unique" | "stocked";
      base_price_minor: string;
      cost_minor: string | null;
      attributes: Record<string, unknown> | null;
      sku_id: string | null;
      barcode: string | null;
      on_hand: number;
    }[]
  >`
    select p.id, p.title, p.description, p.brand, p.condition, p.item_type, p.base_price_minor, p.cost_minor,
           p.attributes, sk.id as sku_id, sk.barcode, coalesce(st.on_hand, 0)::int as on_hand
    from public.products p
    left join public.skus sk on sk.product_id = p.id and sk.deleted_at is null
    left join public.sku_stock st on st.sku_id = sk.id
    where p.workspace_id = ${workspaceId} and p.id = ${productId} and p.deleted_at is null
    order by sk.created_at
    limit 1`;
  if (!p) return null;
  const [photos, listings] = await Promise.all([
    sql<{ storage_path: string }[]>`
      select storage_path from public.product_photos where product_id = ${p.id} order by position`,
    p.sku_id
      ? sql<{ id: string; channel: string; display_name: string; own_fields: string[] | null }[]>`
          select cl.id, ca.channel, ca.display_name, cl.own_fields
          from public.channel_listings cl
          join public.channel_accounts ca on ca.id = cl.channel_account_id and ca.deleted_at is null
          where cl.workspace_id = ${workspaceId} and cl.sku_id = ${p.sku_id}
            and cl.managed and cl.status in ('active','pending','error')
          order by cl.created_at`
      : Promise.resolve([]),
  ]);
  const a = p.attributes ?? {};
  const text = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
  const book = a.book as { title?: string; author?: string } | undefined;
  const condition = (p.condition ?? "used_very_good") as EditProductResponse["fields"]["condition"];
  return {
    id: p.id,
    fields: {
      title: p.title,
      description: p.description ?? "",
      priceMinor: Number(p.base_price_minor),
      condition,
      brand: p.brand ?? "",
      colour: text("colour"),
      size: text("size"),
      material: text("material"),
      costMinor: p.cost_minor === null ? null : Number(p.cost_minor),
      barcode: p.barcode ?? "",
      photos: photos.map((x) => x.storage_path),
    },
    itemType: p.item_type,
    onHand: p.on_hand,
    barcodeFound: book?.title ? `Found: ${book.title}${book.author ? ` by ${book.author}` : ""}` : null,
    listings: listings.map((l) => ({
      id: l.id,
      channelName: channelName(l.channel),
      accountName: l.display_name,
      keepsOwn: (l.own_fields ?? []).filter((f): f is "title" | "price" | "description" =>
        ["title", "price", "description"].includes(f),
      ),
    })),
  };
}

/**
 * The phone's scan: the workspace's own product with that barcode or SKU, or else what a new
 * product would start from (an ISBN looked up through a connected shop that can).
 */
export async function lookupFor(workspaceId: string, code: string): Promise<LookupResponse> {
  const [found] = await db()<{ id: string; title: string }[]>`
    select p.id, p.title from public.skus sk
    join public.products p on p.id = sk.product_id and p.deleted_at is null
    where sk.workspace_id = ${workspaceId} and sk.deleted_at is null and (sk.barcode = ${code} or lower(sk.sku) = lower(${code}))
    order by p.updated_at desc
    limit 1`;
  if (found) return { kind: "product", productId: found.id, title: found.title };
  const book = isIsbn(code) ? await lookupIsbnFor(workspaceId, code) : undefined;
  return { kind: "new", barcode: code, book: book ?? null, couldNotLook: isIsbn(code) && book === undefined };
}
