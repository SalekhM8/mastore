import Link from "next/link";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { ReviewPrompt } from "@/components/app/ReviewPrompt";
import {
  Badge,
  type BadgeTone,
  Button,
  ButtonLink,
  ChannelChip,
  channelName,
  Empty,
  Notice,
  PageHeader,
  Table,
  Td,
  Th,
} from "@/components/ui";
import { IconArrowRight, IconBox, IconPlus } from "@/components/ui/icons";
import { removedProducts, searchProductIds } from "@/db/catalogue";
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";
import { restoreProduct } from "./actions";

const PAGE_SIZE = 50;

function pounds(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "";
  return `£${(minor / 100).toFixed(2)}`;
}

/** A listing's state on a marketplace, in plain words, for the chip's hover text. */
function listingStatusWords(managed: boolean, status: string): string {
  if (!managed) return "not kept in sync by Mastore";
  switch (status) {
    case "active":
      return "live and in sync";
    case "error":
      return "has a problem, open the product to see it";
    case "ended":
      return "ended";
    case "pending":
      return "being listed";
    case "draft":
      return "not listed yet";
    default:
      return "not kept in sync by Mastore";
  }
}

export default async function CataloguePage(props: PageProps<"/app/catalogue">) {
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const { workspace } = await requireWorkspace();
  if (sp.view === "removed") return <RemovedView workspaceId={workspace.id} notice={notice} error={error} />;
  const supabase = await supabaseServer();

  // Search and filters come from the query string, so a filtered list can be bookmarked or shared.
  const q = typeof sp.q === "string" ? sp.q.slice(0, 100) : "";
  const stock = sp.stock === "in" || sp.stock === "low" || sp.stock === "out" ? sp.stock : undefined;
  const market = typeof sp.market === "string" ? /^(on|off):([0-9a-f-]{36})$/.exec(sp.market) : null;
  const page = Math.max(1, Math.min(10000, Number.parseInt(typeof sp.page === "string" ? sp.page : "1", 10) || 1));
  const { data: accounts } = await supabase
    .from("channel_accounts")
    .select("id, channel, display_name")
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .order("created_at");
  const account = market?.[2] && accounts?.some((a) => a.id === market[2]) ? market[2] : null;
  const found = await searchProductIds(workspace.id, {
    ...(q.trim() ? { q } : {}),
    ...(stock ? { stock } : {}),
    ...(account ? { account: { id: account, listed: market?.[1] === "on" } } : {}),
    page,
    pageSize: PAGE_SIZE,
  });
  const filtered = Boolean(q.trim() || stock || account);
  const { data: rows } = found.ids.length
    ? await supabase
        .from("products")
        .select(
          "id, title, item_type, base_price_minor, cost_minor, status, skus(id, sku, sku_stock(on_hand), channel_listings(id, status, managed, channel_accounts(channel, deleted_at))), product_photos(storage_path, position)",
        )
        .eq("workspace_id", workspace.id)
        .in("id", found.ids)
    : { data: [] };
  // Keep the search's order (newest change first).
  const products = found.ids.map((id) => rows?.find((r) => r.id === id)).filter((r) => r !== undefined);
  const pages = Math.max(1, Math.ceil(found.total / PAGE_SIZE));
  const link = (n: number) => {
    const u = new URLSearchParams();
    if (q.trim()) u.set("q", q);
    if (stock) u.set("stock", stock);
    if (account && market) u.set("market", `${market[1]}:${account}`);
    if (n > 1) u.set("page", String(n));
    const qs = u.toString();
    return `/app/catalogue${qs ? `?${qs}` : ""}`;
  };

  return (
    <div>
      <PageHeader
        eyebrow={`${found.total} product${found.total === 1 ? "" : "s"}${filtered ? " match" : ""}`}
        title="Products"
        description="One record per item. Tick products to publish them to your marketplaces together, or open one to publish it."
        actions={
          <ButtonLink href="/app/catalogue/new">
            <IconPlus size={18} /> Add new
          </ButtonLink>
        }
      />
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ReviewPrompt workspaceId={workspace.id} />
      <form method="get" action="/app/catalogue" className="mb-4 flex flex-wrap items-end gap-3">
        <label className="flex min-w-56 flex-1 flex-col gap-1 t-small font-medium text-ink-2">
          Search
          <input name="q" defaultValue={q} placeholder="Title, SKU or barcode" className="field" />
        </label>
        <label className="flex flex-col gap-1 t-small font-medium text-ink-2">
          Stock
          <select name="stock" defaultValue={stock ?? ""} className="field">
            <option value="">Any</option>
            <option value="in">In stock</option>
            <option value="low">Low stock</option>
            <option value="out">Out of stock</option>
          </select>
        </label>
        {(accounts ?? []).length ? (
          <label className="flex flex-col gap-1 t-small font-medium text-ink-2">
            Marketplace
            <select name="market" defaultValue={account && market ? `${market[1]}:${account}` : ""} className="field">
              <option value="">Any</option>
              {(accounts ?? []).map((a) => (
                <optgroup key={a.id} label={`${channelName(a.channel)} (${a.display_name})`}>
                  <option value={`on:${a.id}`}>Listed on {channelName(a.channel)}</option>
                  <option value={`off:${a.id}`}>Not listed on {channelName(a.channel)}</option>
                </optgroup>
              ))}
            </select>
          </label>
        ) : null}
        <Button type="submit" tone="secondary" size="sm">
          Show
        </Button>
        {filtered ? (
          <Link
            href="/app/catalogue"
            className="t-small font-semibold text-orange-600 underline-offset-4 hover:underline"
          >
            Clear
          </Link>
        ) : null}
        <Link
          href="/app/catalogue?view=removed"
          className="ml-auto t-small font-semibold text-ink-2 underline-offset-4 hover:text-orange-600 hover:underline"
        >
          Removed
        </Link>
      </form>
      {products.length === 0 && filtered ? (
        <Empty title="No products match">
          Try a different search or filter, or{" "}
          <Link href="/app/catalogue" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
            show all products
          </Link>
          .
        </Empty>
      ) : products.length === 0 && page > 1 ? (
        <Empty title="No more products">
          <Link href={link(1)} className="font-semibold text-orange-600 underline-offset-4 hover:underline">
            Back to the first page
          </Link>
          .
        </Empty>
      ) : products.length === 0 ? (
        <Empty
          title="No products yet"
          action={
            <ButtonLink href="/app/catalogue/new" size="sm">
              Add product
            </ButtonLink>
          }
        >
          Add your first product here, or{" "}
          <Link href="/app/channels" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
            connect a marketplace
          </Link>{" "}
          to bring in what you already sell there.
        </Empty>
      ) : (
        <form action="/app/catalogue/publish" method="get">
          <div className="mb-3 flex items-center justify-end gap-3">
            <span className="t-small text-ink-3">Tick products, then</span>
            <Button type="submit" tone="secondary" size="sm">
              Publish selected <IconArrowRight size={16} />
            </Button>
          </div>
          <Table>
            <thead>
              <tr>
                <Th className="w-12">
                  <span className="sr-only">Select</span>
                </Th>
                <Th>Product</Th>
                <Th>
                  <abbr title="Your stock code" className="cursor-help no-underline">
                    SKU
                  </abbr>
                </Th>
                <Th className="text-right">Stock</Th>
                <Th className="text-right">Price</Th>
                <Th>Marketplaces</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const skus = (p.skus ?? []) as Array<{
                  id: string;
                  sku: string;
                  sku_stock: { on_hand: number } | { on_hand: number }[] | null;
                  channel_listings: Array<{
                    id: string;
                    status: string;
                    managed: boolean;
                    channel_accounts: { channel: string; deleted_at: string | null } | null;
                  }>;
                }>;
                const first = skus[0];
                const stockRaw = first?.sku_stock;
                const onHand = Array.isArray(stockRaw) ? (stockRaw[0]?.on_hand ?? 0) : (stockRaw?.on_hand ?? 0);
                const listings = skus
                  .flatMap((s) => s.channel_listings ?? [])
                  .filter((l) => l.channel_accounts && l.channel_accounts.deleted_at === null);
                const photo = ((p.product_photos ?? []) as Array<{ storage_path: string; position: number }>).sort(
                  (a, b) => a.position - b.position,
                )[0]?.storage_path;
                const status = stockStatus(onHand, p.item_type);
                return (
                  <tr key={p.id} className="transition-colors hover:bg-page">
                    <Td>
                      <input type="checkbox" name="ids" value={p.id} aria-label={`Select ${p.title}`} />
                    </Td>
                    <Td className="max-w-md">
                      <Link href={`/app/catalogue/${p.id}`} className="group flex items-center gap-3">
                        <span className="flex h-12 w-12 flex-none items-center justify-center overflow-hidden rounded-[10px] border border-line bg-sunk text-ink-4">
                          {photo ? (
                            // biome-ignore lint/performance/noImgElement: photo URLs come from storage or a marketplace
                            <img src={photo} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <IconBox size={20} />
                          )}
                        </span>
                        <span className="truncate font-medium text-ink group-hover:text-orange-600">{p.title}</span>
                      </Link>
                    </Td>
                    <Td className="tnum text-ink-2">{first?.sku}</Td>
                    <Td className={`tnum text-right ${onHand <= 0 ? "font-semibold text-bad-ink" : ""}`}>{onHand}</Td>
                    <Td className="tnum text-right">{pounds(p.base_price_minor)}</Td>
                    <Td>
                      <div className="flex flex-wrap gap-1.5">
                        {listings.length === 0 ? <span className="t-small text-ink-3">None yet</span> : null}
                        {listings.map((l) => (
                          <span
                            key={l.id}
                            className="relative"
                            title={`${channelName(l.channel_accounts?.channel ?? "")}: ${listingStatusWords(l.managed, l.status)}`}
                          >
                            <ChannelChip channel={l.channel_accounts?.channel ?? ""} />
                            <span
                              aria-hidden="true"
                              className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface ${
                                !l.managed
                                  ? "bg-ink-4"
                                  : l.status === "active"
                                    ? "bg-ok"
                                    : l.status === "error"
                                      ? "bg-bad"
                                      : "bg-warn"
                              }`}
                            />
                          </span>
                        ))}
                      </div>
                    </Td>
                    <Td>
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          {pages > 1 ? (
            <nav aria-label="Pages" className="mt-4 flex items-center justify-between gap-3 t-small text-ink-2">
              {page > 1 ? (
                <Link
                  href={link(page - 1)}
                  className="font-semibold text-orange-600 underline-offset-4 hover:underline"
                >
                  Previous
                </Link>
              ) : (
                <span />
              )}
              <span>
                Page {page} of {pages}
              </span>
              {page < pages ? (
                <Link
                  href={link(page + 1)}
                  className="font-semibold text-orange-600 underline-offset-4 hover:underline"
                >
                  Next
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </form>
      )}
    </div>
  );
}

/** Products removed in the last 30 days, with Restore. Restoring does not relist anything. */
async function RemovedView({
  workspaceId,
  notice,
  error,
}: {
  workspaceId: string;
  notice: string | null;
  error: string | null;
}) {
  const removed = await removedProducts(workspaceId);
  return (
    <div>
      <Link href="/app/catalogue" className="t-small font-medium text-ink-2 hover:text-orange-600">
        ← Products
      </Link>
      <div className="mt-2">
        <PageHeader
          eyebrow="Products"
          title="Removed"
          description="Products you removed in the last 30 days. Restoring one brings it back to your products with its stock history. It is not listed anywhere until you publish it again."
        />
      </div>
      <ClearMessageParams />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {removed.length === 0 ? (
        <Empty title="Nothing removed">Products you remove show here for 30 days, so you can bring them back.</Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Product</Th>
              <Th>
                <abbr title="Your stock code" className="cursor-help no-underline">
                  SKU
                </abbr>
              </Th>
              <Th>Removed</Th>
              <Th>
                <span className="sr-only">Restore</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {removed.map((p) => (
              <tr key={p.id}>
                <Td className="max-w-md truncate font-medium text-ink">{p.title}</Td>
                <Td className="tnum text-ink-2">{p.sku}</Td>
                <Td className="text-ink-2">{new Date(p.removed_at).toLocaleDateString("en-GB")}</Td>
                <Td className="text-right">
                  <form action={restoreProduct}>
                    <input type="hidden" name="productId" value={p.id} />
                    <Button type="submit" tone="secondary" size="sm" pending="Restoring…">
                      Restore
                    </Button>
                  </form>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

/** The board's stock pills: In Stock, Low Stock (3 or fewer, stocked items only; a one-off with 1 is simply in stock), Out of Stock. */
function stockStatus(onHand: number, itemType: string): { label: string; tone: BadgeTone } {
  if (onHand <= 0) return { label: itemType === "unique" ? "Sold" : "Out of stock", tone: "bad" };
  if (itemType === "stocked" && onHand <= 3) return { label: "Low stock", tone: "warn" };
  return { label: "In stock", tone: "ok" };
}
