import Link from "next/link";
import { after } from "next/server";
import { Suspense } from "react";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { MarketplaceProblem, MarketplaceWaiting } from "@/components/app/MarketplaceStatus";
import { RefreshWhilePending } from "@/components/app/RefreshWhilePending";
import { SellEverywhere } from "@/components/app/SellEverywhere";
import { Badge, Button, ButtonLink, Card, ChannelChip, channelName, Notice, PageHeader, Stat } from "@/components/ui";
import { IconChevron } from "@/components/ui/icons";
import { ITEM_TYPE_HELP, ITEM_TYPE_LABEL } from "@/domain/catalogue/item-type";
import type { Channel, ItemType } from "@/domain/channels/types";
import { bufferFor, holdBackNote } from "@/domain/ledger/buffer";
import { enrichProductFromChannels } from "@/jobs/enrich";
import { planProduct } from "@/jobs/listing-plan";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";
import {
  endListing,
  followMastore,
  removeProduct,
  retryListing,
  setListingOwn,
  setStock,
  startSyncing,
} from "../actions";
import { publishEverywhere } from "../publish-actions";

function pounds(minor: number | string | null | undefined): string {
  if (minor === null || minor === undefined) return "unknown";
  return `£${(Number(minor) / 100).toFixed(2)}`;
}

const LISTING_LABEL: Record<string, string> = {
  pending: "Publishing…",
  active: "Live",
  ended: "Ended",
  error: "Failed",
  draft: "Draft",
  unmanaged: "Not synced by Mastore",
};

/** The marketplace's reason for a failed listing, as stored by the push queue. */
function failureReason(e: unknown): string | null {
  if (!e || typeof e !== "object") return null;
  const r = e as { messageForSeller?: unknown; message?: unknown };
  const m =
    typeof r.messageForSeller === "string" ? r.messageForSeller : typeof r.message === "string" ? r.message : null;
  return m?.trim() || null;
}

export default async function ProductPage(props: PageProps<"/app/catalogue/[id]">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const saved = sp.saved === "1";
  const keep = typeof sp.keep === "string" ? sp.keep.split(",").filter((x) => /^[0-9a-f-]{36}$/.test(x)) : [];
  const { workspace, role } = await requireWorkspace();
  const supabase = await supabaseServer();

  const { data: product } = await supabase
    .from("products")
    .select(
      "id, title, description, brand, condition, item_type, base_price_minor, cost_minor, status, created_at, attributes, skus(id, sku, barcode, deleted_at, sku_stock(on_hand), channel_listings(id, status, managed, external_listing_id, external_ids, pushed_quantity, last_error, channel_account_id, price_minor, title_snapshot, own_fields, channel_payload, channel_accounts(channel, display_name, deleted_at, account_settings))), product_photos(storage_path, position)",
    )
    .eq("workspace_id", workspace.id)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();

  if (!product) {
    return (
      <p className="text-sm text-ink-2">
        Product not found.{" "}
        <Link href="/app/catalogue" className="underline">
          Back to products
        </Link>
      </p>
    );
  }
  // Imported products: fill missing description, photos, brand and barcode from the channel, after
  // the page is sent. The page re-renders on its own when the activity feed records the import.
  const productId = product.id;
  after(() => enrichProductFromChannels(workspace.id, productId).catch(() => undefined));
  const skus = (
    (product.skus ?? []) as Array<{
      id: string;
      sku: string;
      barcode: string | null;
      deleted_at: string | null;
      sku_stock: { on_hand: number } | { on_hand: number }[] | null;
      channel_listings: Array<{
        id: string;
        status: string;
        managed: boolean;
        external_listing_id: string;
        external_ids: Record<string, string> | null;
        pushed_quantity: number | null;
        last_error: unknown;
        channel_account_id: string;
        price_minor: number | string | null;
        title_snapshot: string | null;
        channel_payload?: {
          review?: {
            state?: string;
            message?: string;
            badge?: string;
            action?: { label: string; url: string };
            checked_at?: string;
          };
        } | null;
        own_fields: string[] | null;
        channel_accounts: {
          channel: string;
          display_name: string;
          deleted_at: string | null;
          account_settings: Record<string, unknown> | null;
        } | null;
      }>;
    }>
  ).filter((s) => !s.deleted_at);
  const sku = skus[0];
  const stockRaw = sku?.sku_stock;
  const onHand = Array.isArray(stockRaw) ? (stockRaw[0]?.on_hand ?? 0) : (stockRaw?.on_hand ?? 0);
  const listings = (sku?.channel_listings ?? []).filter(
    (l) => l.channel_accounts && l.channel_accounts.deleted_at === null,
  );
  const photos = ((product.product_photos ?? []) as Array<{ storage_path: string; position: number }>).sort(
    (a, b) => a.position - b.position,
  );
  const itemType = product.item_type as ItemType;
  // What the ISBN lookup found (done once while planning, through a connected shop that can).
  const book = ((product.attributes ?? {}) as Record<string, unknown>).book as
    | { title?: string; author?: string; looked_up_at?: string }
    | undefined;
  const barcodeFound = book?.title ? `${book.title}${book.author ? ` by ${book.author}` : ""}` : null;
  // Listed on: Mastore's listings, plus ones already on a marketplace that it does not sync yet.
  const shownListings = listings.filter(
    (l) => (l.managed && ["active", "pending", "error"].includes(l.status)) || (!l.managed && l.status === "active"),
  );
  const margin = product.cost_minor === null ? null : Number(product.base_price_minor) - Number(product.cost_minor);

  return (
    <div className="mx-auto max-w-4xl">
      <Link
        href="/app/catalogue"
        className="inline-flex items-center gap-1 t-small font-medium text-ink-2 transition-colors hover:text-orange-600"
      >
        <IconChevron dir="left" size={16} /> Products
      </Link>
      <div className="mt-2">
        <PageHeader
          eyebrow={sku?.sku ?? ""}
          title={product.title}
          actions={
            <ButtonLink href={`/app/catalogue/${product.id}/edit`} tone="tertiary">
              Edit details
            </ButtonLink>
          }
        />
      </div>
      <ClearMessageParams />
      {/* "Publishing to …" is only true while a listing is still on its way; after that the marketplace row says what happened. */}
      {notice && !(notice.startsWith("Publishing to") && !listings.some((l) => l.status === "pending")) ? (
        <Notice>
          {notice.startsWith("Publishing to") ? `${notice} The marketplace's row below updates by itself.` : notice}
        </Notice>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="In stock" value={onHand} tone={onHand <= 0 ? "bad" : "default"} />
        <Stat label="Price" value={pounds(product.base_price_minor)} />
        <Stat label="Cost" value={pounds(product.cost_minor)} />
        <Stat label="Margin before fees" value={margin === null ? "unknown" : pounds(margin)} />
      </div>

      <Card className="mt-6">
        <form action={setStock} className="mb-5 flex flex-wrap items-end gap-3 border-b border-line pb-5">
          <input type="hidden" name="productId" value={product.id} />
          <div className="flex flex-col gap-1">
            <label className="t-small font-medium text-ink-2" htmlFor="quantity">
              Set stock to
            </label>
            <input
              id="quantity"
              name="quantity"
              type="number"
              min={0}
              step={1}
              defaultValue={onHand}
              className="field tnum w-28"
            />
          </div>
          <Button type="submit" tone="secondary" size="sm">
            Update stock everywhere
          </Button>
          <span className="t-small text-ink-2">
            Every live listing gets the new quantity, less any hold-back. Most marketplaces show it within a minute;
            Amazon takes 5 to 15 minutes and shows 1 fewer by default.
          </span>
        </form>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
          <div>
            <dt className="t-small text-ink-3">Type</dt>
            <dd className="mt-0.5 font-medium text-ink">{ITEM_TYPE_LABEL[itemType] ?? product.item_type}</dd>
          </div>
          {[
            ["Condition", product.condition?.replaceAll("_", " ") ?? "not set"],
            ["Brand", product.brand ?? "not set"],
            ["Added", new Date(product.created_at).toLocaleDateString("en-GB")],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="t-small text-ink-3">{k}</dt>
              <dd className="mt-0.5 font-medium capitalize text-ink">{v}</dd>
            </div>
          ))}
          {sku?.barcode ? (
            <div className="col-span-2">
              <dt className="t-small text-ink-3">Barcode</dt>
              <dd className="mt-0.5 font-medium text-ink">
                <span className="tnum">{sku.barcode}</span>
                {barcodeFound ? <span className="font-normal text-ink-2"> · Found: {barcodeFound}</span> : null}
              </dd>
            </div>
          ) : null}
        </dl>
        <p className="mt-3 t-small text-ink-2">{ITEM_TYPE_HELP[itemType]} Change the type under Edit details.</p>
        {photos.length ? (
          <div className="mt-4 flex flex-wrap gap-2">
            {photos.map((p) => (
              // biome-ignore lint/performance/noImgElement: external marketplace photo URLs
              <img
                key={p.position}
                src={p.storage_path}
                alt=""
                className="h-24 w-24 rounded-[12px] border border-line object-cover"
              />
            ))}
          </div>
        ) : null}
        <p className="mt-5 whitespace-pre-wrap text-[15px] leading-6 text-ink-2">{product.description}</p>
      </Card>

      {shownListings.length ? (
        <>
          <h2 id="listed-on" className="t-h4 mt-10 mb-1 scroll-mt-6 text-ink">
            Listed on
          </h2>
          <p className="mb-4 text-ink-2">
            Stock is shared everywhere. Title, price and description follow this product, except where a marketplace
            keeps its own.
          </p>
          <Card className="p-0">
            <ul>
              {shownListings.map((l) => {
                const own = (l.own_fields ?? []).filter((f) => ["title", "price", "description"].includes(f));
                const name = l.channel_accounts?.display_name ?? "";
                const shop = l.channel_accounts ? channelName(l.channel_accounts.channel) : "this marketplace";
                const live = l.status === "active" && !l.external_listing_id?.startsWith("pending:");
                const reason = l.status === "error" ? failureReason(l.last_error) : null;
                // A shop that applies stock slowly is shown a few fewer, so the last unit can't sell twice.
                const hold =
                  l.managed && live && l.channel_accounts
                    ? holdBackNote(
                        onHand,
                        bufferFor(
                          l.channel_accounts.channel as Channel,
                          l.channel_accounts.account_settings?.defaults as Record<string, unknown> | undefined,
                        ),
                        itemType,
                        shop,
                      )
                    : null;
                return (
                  <li
                    key={l.id}
                    className="flex flex-col gap-3 border-b border-line/70 px-5 py-4 last:border-b-0 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {l.channel_accounts ? <ChannelChip channel={l.channel_accounts.channel} label /> : null}
                        {l.status === "active" && l.channel_payload?.review?.state === "processing" ? (
                          <Badge tone="orange">
                            Waiting for{" "}
                            {l.channel_accounts ? channelName(l.channel_accounts.channel) : "the marketplace"}
                          </Badge>
                        ) : l.status === "active" && l.channel_payload?.review?.state === "problem" ? (
                          <Badge tone="warn">
                            {l.channel_payload.review.badge ??
                              (l.channel_payload.review.action ? "Needs approval" : "Hidden from buyers")}
                          </Badge>
                        ) : (
                          <Badge
                            tone={
                              !l.managed
                                ? "muted"
                                : l.status === "active"
                                  ? "ok"
                                  : l.status === "error"
                                    ? "bad"
                                    : "neutral"
                            }
                          >
                            {l.managed ? (LISTING_LABEL[l.status] ?? l.status) : "Not synced by Mastore"}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-2 t-small text-ink-2">
                        {name} · <span className="tnum">{pounds(l.price_minor)}</span>
                        {l.managed && live && l.pushed_quantity !== null && !hold ? (
                          <>
                            {" "}
                            · <span className="tnum">Shows {l.pushed_quantity}</span>
                          </>
                        ) : null}
                      </div>
                      {hold ? (
                        <div className="mt-1 t-small text-ink-2">
                          {hold.text}{" "}
                          <Link
                            href={`/app/channels/${l.channel_account_id}/settings?next=${encodeURIComponent(`/app/catalogue/${product.id}`)}`}
                            className="font-semibold text-orange-600 underline-offset-4 hover:underline"
                          >
                            Change hold-back
                          </Link>
                        </div>
                      ) : null}
                      {l.status === "error" ? (
                        <div className="mt-2 flex flex-wrap items-center gap-3">
                          <span className="t-small text-bad-ink">
                            {reason ?? `${shop} did not accept the last change, and did not say why.`}
                          </span>
                          <form action={retryListing}>
                            <input type="hidden" name="productId" value={product.id} />
                            <input type="hidden" name="listingId" value={l.id} />
                            <Button type="submit" tone="secondary" size="sm" pending="Sending…">
                              Try again
                            </Button>
                          </form>
                        </div>
                      ) : null}
                      {!l.managed ? (
                        <form action={startSyncing} className="mt-3 flex flex-wrap items-center gap-3">
                          <input type="hidden" name="productId" value={product.id} />
                          <input type="hidden" name="listingId" value={l.id} />
                          <span className="t-small text-ink-2">
                            Already on {shop} before Mastore. Syncing it sets its stock to {onHand} and keeps it in step
                            from then on.
                          </span>
                          <Button type="submit" tone="secondary" size="sm" pending="Starting…">
                            Start syncing
                          </Button>
                        </form>
                      ) : null}
                      {l.status === "active" &&
                      l.channel_payload?.review?.state === "problem" &&
                      l.channel_payload.review.message ? (
                        <div className="mt-3">
                          <MarketplaceProblem
                            label={l.channel_accounts ? channelName(l.channel_accounts.channel) : "The marketplace"}
                            message={l.channel_payload.review.message}
                            action={l.channel_payload.review.action}
                          />
                        </div>
                      ) : l.status === "active" && l.channel_payload?.review?.state === "processing" ? (
                        <div className="mt-2">
                          <MarketplaceWaiting
                            label={l.channel_accounts ? channelName(l.channel_accounts.channel) : "The marketplace"}
                            since={l.channel_payload.review.checked_at}
                            reference={
                              l.channel_accounts?.channel === "amazon"
                                ? `SKU ${l.external_listing_id}${l.external_ids?.asin ? `, ASIN ${l.external_ids.asin}` : ""}`
                                : `listing ${l.external_listing_id}`
                            }
                          />
                        </div>
                      ) : null}
                      {own.includes("title") && l.title_snapshot ? (
                        <div className="mt-1 t-small text-ink-2">Title here: {l.title_snapshot}</div>
                      ) : null}
                      {l.managed && live ? (
                        <details
                          className="group mt-3"
                          open={
                            l.channel_payload?.review?.state === "problem" &&
                            /price/i.test(l.channel_payload.review.message ?? "")
                          }
                        >
                          <summary className="btn btn-secondary btn-sm w-fit cursor-pointer list-none">
                            Change {l.channel_accounts?.channel === "amazon" ? "price" : "price or title"} on{" "}
                            {l.channel_accounts ? channelName(l.channel_accounts.channel) : "this marketplace"} only
                          </summary>
                          <form
                            action={setListingOwn}
                            className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[140px_1fr_auto] sm:items-end"
                          >
                            <input type="hidden" name="productId" value={product.id} />
                            <input type="hidden" name="listingId" value={l.id} />
                            <input type="hidden" name="current_price" value={l.price_minor ?? ""} />
                            <input type="hidden" name="current_title" value={l.title_snapshot ?? ""} />
                            <label className="flex flex-col gap-1 t-small font-medium text-ink">
                              Price, £
                              <input
                                key={l.price_minor ?? ""}
                                name="price"
                                inputMode="decimal"
                                defaultValue={l.price_minor !== null ? (Number(l.price_minor) / 100).toFixed(2) : ""}
                                className="field"
                              />
                            </label>
                            {/* Amazon titles belong to Amazon's catalogue product; a seller cannot change them. */}
                            {l.channel_accounts?.channel === "amazon" ? (
                              <span />
                            ) : (
                              <label className="flex flex-col gap-1 t-small font-medium text-ink">
                                Title
                                <input
                                  name="title"
                                  maxLength={500}
                                  defaultValue={l.title_snapshot ?? ""}
                                  className="field"
                                />
                              </label>
                            )}
                            <Button type="submit" size="sm" pending="Saving…">
                              Save for this marketplace
                            </Button>
                          </form>
                          <p className="mt-2 t-small text-ink-3">
                            Only this marketplace changes. Your product and other marketplaces stay as they are.
                          </p>
                        </details>
                      ) : null}
                      {l.managed &&
                      (live || (l.status === "error" && !l.external_listing_id.startsWith("pending:"))) ? (
                        <details className="mt-3">
                          <summary className="w-fit cursor-pointer list-none t-small font-semibold text-bad-ink underline-offset-4 hover:underline">
                            End on {shop}
                          </summary>
                          <form action={endListing} className="mt-2 flex flex-wrap items-center gap-3 text-[15px]">
                            <input type="hidden" name="productId" value={product.id} />
                            <input type="hidden" name="listingId" value={l.id} />
                            <label className="flex items-center gap-2 text-ink-2">
                              <input type="checkbox" name="confirm" />
                              End this listing on {shop} only. Your stock and other marketplaces stay as they are, and
                              you can publish here again later.
                            </label>
                            <Button type="submit" tone="danger" size="sm" pending="Ending…">
                              End on {shop}
                            </Button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                    {!l.managed ? null : own.length > 0 ? (
                      <div className="flex flex-col gap-2 sm:items-end">
                        {own.map((field) => (
                          <form key={field} action={followMastore} className="flex items-center gap-2">
                            <input type="hidden" name="productId" value={product.id} />
                            <input type="hidden" name="listingId" value={l.id} />
                            <input type="hidden" name="field" value={field} />
                            <span className="whitespace-nowrap t-small text-ink-2">Keeps its own {field}</span>
                            <Button type="submit" tone="tertiary" size="sm">
                              Use the product's {field}
                            </Button>
                          </form>
                        ))}
                      </div>
                    ) : (
                      <span className="t-small text-ink-2">Follows this product</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        </>
      ) : null}

      <RefreshWhilePending active={listings.some((x) => x.status === "pending")} />
      <h2 id="sell-on" className="t-h4 mt-10 mb-1 scroll-mt-6 text-ink">
        Sell on
      </h2>
      <p className="mb-4 text-ink-2">
        Mastore picks each marketplace's category and fills its details from this product. Every ready marketplace is
        ticked. Fix anything flagged, untick where you don't want to sell, publish once.
      </p>
      {saved ? <Notice>Saved. Nothing was published.</Notice> : null}
      <Card className="p-0">
        {/* Planning asks each marketplace live (categories, catalogue matches): it streams in so the
            rest of the page never waits for the slowest marketplace. */}
        <Suspense fallback={<SellOnLoading />}>
          <SellOnPanel workspaceId={workspace.id} productId={product.id} keep={keep} isOwner={role === "owner"} />
        </Suspense>
      </Card>

      <h2 className="t-h4 mt-10 mb-3 text-ink">Remove</h2>
      <Card>
        <form action={removeProduct} className="flex flex-wrap items-center gap-4 text-[15px]">
          <input type="hidden" name="productId" value={product.id} />
          <label className="flex items-center gap-2 text-ink-2">
            <input type="checkbox" name="confirm" />
            End this item on every marketplace and remove it from your products. You can restore it from Removed for 30
            days.
          </label>
          <Button type="submit" tone="danger" size="sm">
            Remove product
          </Button>
        </form>
      </Card>
    </div>
  );
}

async function SellOnPanel({
  workspaceId,
  productId,
  keep,
  isOwner,
}: {
  workspaceId: string;
  productId: string;
  keep: Parameters<typeof SellEverywhere>[0]["keep"];
  isOwner: boolean;
}) {
  const planned = await planProduct(workspaceId, productId);
  return (
    <SellEverywhere
      productId={productId}
      action={publishEverywhere}
      keep={keep}
      isOwner={isOwner}
      plans={(planned?.plans ?? []).map((p) => ({
        accountId: p.accountId,
        label: p.label,
        accountName: p.accountName,
        categoryLabel: p.categoryLabel,
        category: p.category,
        suggestions: [...p.suggestions].slice(0, 8),
        canSearch: p.canSearch,
        requirements: p.requirements.map((r) => ({
          name: r.name,
          ...(r.label ? { label: r.label } : {}),
          required: r.required,
          ...(r.selectionOnly ? { selectionOnly: true } : {}),
          ...(r.values ? { values: [...r.values].slice(0, r.selectionOnly ? 400 : 300) } : {}),
          ...(r.valueLabels ? { valueLabels: [...r.valueLabels] } : {}),
        })),
        values: { ...p.values },
        sources: { ...p.sources },
        missing: p.missing.map((m) => m.name),
        problems: [...p.problems],
        ...(p.blocker ? { blocker: p.blocker } : {}),
        listing: p.listing,
        ready: p.ready,
        priceMinor: p.priceMinor,
        priceRule: p.priceRule,
        ...(p.unavailable ? { unavailable: p.unavailable } : {}),
      }))}
    />
  );
}

function SellOnLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Checking each marketplace" className="divide-y divide-line">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4">
          <div className="skeleton h-5 w-5 flex-none" />
          <div className="min-w-0 flex-1">
            <div className="skeleton h-4 w-40" />
            <div className="skeleton mt-2 h-3 w-64 max-w-full" />
          </div>
        </div>
      ))}
      <p className="px-5 py-3 t-small text-ink-3">Checking what each marketplace needs…</p>
    </div>
  );
}
