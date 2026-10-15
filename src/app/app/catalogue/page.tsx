import Link from "next/link";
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
import { supabaseServer } from "@/lib/supabase/server";
import { requireWorkspace } from "@/lib/workspace";

function pounds(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return "";
  return `£${(minor / 100).toFixed(2)}`;
}

export default async function CataloguePage(props: PageProps<"/app/catalogue">) {
  const sp = await props.searchParams;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  const { workspace } = await requireWorkspace();
  const supabase = await supabaseServer();
  const { data: products } = await supabase
    .from("products")
    .select(
      "id, title, item_type, base_price_minor, cost_minor, status, skus(id, sku, sku_stock(on_hand), channel_listings(id, status, managed, channel_accounts(channel, deleted_at))), product_photos(storage_path, position)",
    )
    .eq("workspace_id", workspace.id)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(500);

  return (
    <div>
      <PageHeader
        eyebrow={`${products?.length ?? 0} products`}
        title="Products"
        description="One record per item. Tick products to publish them to your marketplaces together, or open one to publish it."
        actions={
          <ButtonLink href="/app/catalogue/new">
            <IconPlus size={18} /> Add new
          </ButtonLink>
        }
      />
      {notice ? <Notice>{notice}</Notice> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <ReviewPrompt workspaceId={workspace.id} />
      {(products?.length ?? 0) === 0 ? (
        <Empty
          title="No products yet"
          action={
            <ButtonLink href="/app/catalogue/new" size="sm">
              Add product
            </ButtonLink>
          }
        >
          Get started by adding your first product or importing from a marketplace.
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
                <Th>SKU</Th>
                <Th className="text-right">Stock</Th>
                <Th className="text-right">Price</Th>
                <Th>Marketplaces</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {products?.map((p) => {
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
                            title={`${channelName(l.channel_accounts?.channel ?? "")}: ${l.managed ? l.status : "not synced"}`}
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
        </form>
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
