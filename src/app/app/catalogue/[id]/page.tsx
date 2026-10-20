import Link from "next/link";
import { after } from "next/server";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { MarketplaceProblem, MarketplaceWaiting } from "@/components/app/MarketplaceStatus";
import { RefreshWhilePending } from "@/components/app/RefreshWhilePending";
import { SellEverywhere } from "@/components/app/SellEverywhere";
import { Badge, Button, ButtonLink, Card, ChannelChip, channelName, Notice, PageHeader, Stat } from "@/components/ui";
import { IconChevron } from "@/components/ui/icons";
import { enrichProductFromChannels } from "@/jobs/enrich";
import { planProduct } from "@/jobs/listing-plan";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";
import { followMastore, publishToChannel, removeProduct, setListingOwn, setStock } from "../actions";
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
  unmanaged: "Not managed",
};

export default async function ProductPage(props: PageProps<"/app/catalogue/[id]">) {
  const { id } = await props.params;
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const saved = sp.saved === "1";
  const keep = typeof sp.keep === "string" ? sp.keep.split(",").filter((x) => /^[0-9a-f-]{36}$/.test(x)) : [];
  const { workspace } = await requireWorkspace();
  const supabase = await supabaseServer();

  const [{ data: product }, { data: accounts }] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, title, description, brand, condition, item_type, base_price_minor, cost_minor, status, created_at, skus(id, sku, sku_stock(on_hand), channel_listings(id, status, managed, external_listing_id, external_ids, pushed_quantity, last_error, channel_account_id, price_minor, title_snapshot, own_fields, channel_payload, channel_accounts(channel, display_name, deleted_at))), product_photos(storage_path, position)",
      )
      .eq("workspace_id", workspace.id)
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle(),
    supabase
      .from("channel_accounts")
      .select("id, channel, display_name, status")
      .eq("workspace_id", workspace.id)
      .is("deleted_at", null)
      .order("created_at"),
  ]);

  if (!product) {
    return (
      <p className="text-sm text-ink-2">
        Product not found.{" "}
        <Link href="/app/catalogue" className="underline">
          Back to catalogue
        </Link>
      </p>
    );
  }
  // Imported products: fill missing description, photos, brand and barcode from the channel, after
  // the page is sent. The page re-renders on its own when the activity feed records the import.
  const productId = product.id;
  after(() => enrichProductFromChannels(workspace.id, productId).catch(() => undefined));
  const planned = await planProduct(workspace.id, productId);
  const skus = (product.skus ?? []) as Array<{
    id: string;
    sku: string;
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
      channel_accounts: { channel: string; display_name: string; deleted_at: string | null } | null;
    }>;
  }>;
  const sku = skus[0];
  const stockRaw = sku?.sku_stock;
  const onHand = Array.isArray(stockRaw) ? (stockRaw[0]?.on_hand ?? 0) : (stockRaw?.on_hand ?? 0);
  const listings = (sku?.channel_listings ?? []).filter(
    (l) => l.channel_accounts && l.channel_accounts.deleted_at === null,
  );
  const listedOn = new Set(listings.map((l) => l.channel_account_id));
  const photos = ((product.product_photos ?? []) as Array<{ storage_path: string; position: number }>).sort(
    (a, b) => a.position - b.position,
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
          <span className="t-small text-ink-2">Every live listing gets the new quantity within a minute.</span>
        </form>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
          {[
            ["Type", product.item_type],
            ["Condition", product.condition?.replaceAll("_", " ") ?? "not set"],
            ["Brand", product.brand ?? "not set"],
            ["Added", new Date(product.created_at).toLocaleDateString("en-GB")],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="t-small text-ink-3">{k}</dt>
              <dd className="mt-0.5 font-medium capitalize text-ink">{v}</dd>
            </div>
          ))}
        </dl>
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

      {listings.some((l) => l.managed && ["active", "pending", "error"].includes(l.status)) ? (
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
              {listings
                .filter((l) => l.managed && ["active", "pending", "error"].includes(l.status))
                .map((l) => {
                  const own = (l.own_fields ?? []).filter((f) => ["title", "price", "description"].includes(f));
                  const name = l.channel_accounts?.display_name ?? "";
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
                            <Badge tone={l.status === "active" ? "ok" : l.status === "error" ? "bad" : "neutral"}>
                              {LISTING_LABEL[l.status] ?? l.status}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-2 t-small text-ink-2">
                          {name} · <span className="tnum">{pounds(l.price_minor)}</span>
                        </div>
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
                        {l.status === "active" && !l.external_listing_id?.startsWith("pending:") ? (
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
                      </div>
                      {own.length > 0 ? (
                        <div className="flex flex-col gap-2 sm:items-end">
                          {own.map((field) => (
                            <form key={field} action={followMastore} className="flex items-center gap-2">
                              <input type="hidden" name="productId" value={product.id} />
                              <input type="hidden" name="listingId" value={l.id} />
                              <input type="hidden" name="field" value={field} />
                              <span className="whitespace-nowrap t-small text-ink-2">Own {field}</span>
                              <Button type="submit" tone="tertiary" size="sm">
                                Use Mastore's {field}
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
        Mastore picks each marketplace's category and fills its details from this product. Fix anything flagged, tick
        where to sell, publish once.
      </p>
      {saved ? <Notice>Saved. Nothing was published.</Notice> : null}
      <Card className="p-0">
        <SellEverywhere
          productId={product.id}
          action={publishEverywhere}
          keep={keep}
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
      </Card>

      <h2 className="t-h4 mt-10 mb-3 text-ink">Remove</h2>
      <Card>
        <form action={removeProduct} className="flex flex-wrap items-center gap-4 text-[15px]">
          <input type="hidden" name="productId" value={product.id} />
          <label className="flex items-center gap-2 text-ink-2">
            <input type="checkbox" name="confirm" />
            End this item on every channel and remove it from the catalogue
          </label>
          <Button type="submit" tone="danger" size="sm">
            Remove product
          </Button>
        </form>
      </Card>
    </div>
  );
}
