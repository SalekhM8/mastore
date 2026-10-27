import Link from "next/link";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, ButtonLink, Card, ChannelChip, channelName, Empty, Notice, PageHeader } from "@/components/ui";
import { IconCheck } from "@/components/ui/icons";
import { loadReview, type ReviewGroup, type ReviewProduct } from "@/lib/operations/review";
import { supabaseServer } from "@/lib/supabase/server";
import { ownerToAsk, requireWorkspace } from "@/lib/workspace";
import { confirmReview } from "./actions";

function pounds(minor: number | null): string {
  return minor === null ? "" : `£${(minor / 100).toFixed(2)}`;
}

function list(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

const WHY: Record<ReviewGroup["reason"], (strong: boolean) => string> = {
  sku: () => "Same SKU (your own product code)",
  barcode: () => "Same barcode",
  title: (strong) => (strong ? "Almost identical titles" : "Similar titles: check the photos"),
};

function Tile({ p, listingIndex }: { p: ReviewProduct; listingIndex?: number }) {
  const shown = listingIndex === undefined ? p.listings : [p.listings[listingIndex]].filter(Boolean);
  return (
    <div className="flex min-w-0 gap-3 rounded-[14px] border border-line bg-surface p-3">
      {p.photo ? (
        // biome-ignore lint/performance/noImgElement: marketplace photo URLs
        <img src={p.photo} alt="" className="h-20 w-20 flex-none rounded-[10px] border border-line object-cover" />
      ) : (
        <div className="flex h-20 w-20 flex-none items-center justify-center rounded-[10px] bg-sunk t-small text-ink-3">
          No photo
        </div>
      )}
      <div className="min-w-0">
        {shown.map((l) =>
          l ? (
            <div key={`${l.channel}-${l.shop}`} className="mb-1 flex flex-wrap items-center gap-2">
              <ChannelChip channel={l.channel} label />
            </div>
          ) : null,
        )}
        <p className="line-clamp-2 font-medium text-ink">{p.title}</p>
        {shown.map((l) =>
          l ? (
            <p key={`m-${l.channel}-${l.shop}`} className="mt-0.5 t-small tnum text-ink-2">
              {[pounds(l.priceMinor), l.quantity === null ? null : `${l.quantity} in stock`, l.shop]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null,
        )}
      </div>
    </div>
  );
}

export default async function ReviewPage(props: PageProps<"/app/catalogue/review">) {
  const { workspace, role } = await requireWorkspace();
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const review = await loadReview(workspace.id);

  if (review.waiting === 0) {
    // Say what is actually true: no shops connected, or nothing waiting (and whether sync is on).
    const supabase = await supabaseServer();
    const { data: accounts } = await supabase
      .from("channel_accounts")
      .select("id, channel, sync_enabled")
      .eq("workspace_id", workspace.id)
      .is("deleted_at", null);
    const off = (accounts ?? []).filter((a) => !a.sync_enabled);
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader eyebrow="Products" title="Imported listings" />
        {(accounts ?? []).length === 0 ? (
          <Empty
            title="No marketplaces connected yet"
            action={
              <ButtonLink href="/app/channels" size="sm">
                Go to Marketplaces
              </ButtonLink>
            }
          >
            Connect a marketplace and anything already listed there shows up here to check first.
          </Empty>
        ) : (
          <Empty title="Nothing to check" icon={<IconCheck size={40} />}>
            Every imported listing is linked to a product.
            {off.length
              ? ` Sync is off for ${off.map((a) => channelName(a.channel)).join(" and ")}, so stock there is not updated. ${role === "owner" ? "Turn it on under Marketplaces." : `Ask ${await ownerToAsk(workspace.id)} to turn it on.`}`
              : " When you connect another marketplace, anything already listed there shows up here first."}
          </Empty>
        )}
      </div>
    );
  }

  const shown = review.groups.length;
  const from = list(review.marketplaces);
  const listings = `${review.waiting} listing${review.waiting === 1 ? "" : "s"}`;
  const intro =
    shown > 0
      ? `${listings} came in from ${from}. ${shown} item${shown === 1 ? " is" : "s are"} on more than one marketplace: check ${shown === 1 ? "it" : "them"}, then Mastore keeps everything in sync.`
      : `${listings} came in from ${from}, and none of them look like the same item on two marketplaces. Confirm and Mastore keeps them all in sync.`;

  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/app/catalogue" className="t-small font-medium text-ink-2 hover:text-orange-600">
        ← Products
      </Link>
      <div className="mt-2">
        <PageHeader title="Check your imported listings" description={intro} />
      </div>
      <ClearMessageParams />
      {error ? <Notice kind="error">{error}</Notice> : null}

      <form action={confirmReview} className="flex flex-col gap-4">
        {review.groups.map((g, i) => {
          const id = `g${i}`;
          const sku = g.reason === "sku";
          const only = g.products[0];
          return (
            <Card key={g.products.map((p) => p.productId).join("-")} className="group">
              <input type="hidden" name={`members:${i}`} value={g.products.map((p) => p.productId).join(",")} />
              <input type="hidden" name={`title:${i}`} value={only?.title ?? ""} />
              <p className="t-small font-semibold uppercase tracking-wide text-orange-600">{WHY[g.reason](g.strong)}</p>
              {sku ? (
                <p className="mt-1 t-small text-ink-2">
                  Already one product on these marketplaces. Just confirm how many you have.
                </p>
              ) : null}

              <div className={`mt-3 grid grid-cols-1 gap-3 ${sku ? "" : "sm:grid-cols-2"}`}>
                {sku && only
                  ? only.listings.map((l, li) => <Tile key={`${l.channel}-${l.shop}`} p={only} listingIndex={li} />)
                  : g.products.map((p) => <Tile key={p.productId} p={p} />)}
              </div>

              {sku ? (
                <input type="hidden" name={`decision:${i}`} value="merge" />
              ) : (
                <fieldset className="mt-4 flex flex-col gap-2 text-[15px]">
                  <legend className="sr-only">Is this the same item?</legend>
                  <label className="flex items-center gap-3">
                    <input
                      type="radio"
                      name={`decision:${i}`}
                      value="merge"
                      defaultChecked={g.strong}
                      className="h-4 w-4 accent-orange-600"
                    />
                    <span>
                      <span className="font-medium text-ink">Same item.</span>{" "}
                      <span className="text-ink-2">Keep one stock count across these marketplaces.</span>
                    </span>
                  </label>
                  <label className="flex items-center gap-3">
                    <input
                      type="radio"
                      name={`decision:${i}`}
                      value="separate"
                      defaultChecked={!g.strong}
                      className="h-4 w-4 accent-orange-600"
                    />
                    <span>
                      <span className="font-medium text-ink">Different items.</span>{" "}
                      <span className="text-ink-2">Keep them apart; Mastore won't suggest this again.</span>
                    </span>
                  </label>
                </fieldset>
              )}

              <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-line pt-4 group-has-[input[value=separate]:checked]:hidden">
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${id}-stock`} className="t-small font-medium text-ink-2">
                    How many do you have?
                  </label>
                  <input
                    id={`${id}-stock`}
                    name={`stock:${i}`}
                    type="number"
                    min={0}
                    step={1}
                    defaultValue={g.suggestedStock}
                    className="field tnum w-28"
                  />
                </div>
                <p className="max-w-sm t-small text-ink-2">
                  We've filled in the lowest count these marketplaces show, so nothing oversells. Every marketplace will
                  show this number, less any hold-back (Amazon shows 1 fewer by default).
                </p>
              </div>
            </Card>
          );
        })}

        <Card>
          <p className="text-ink-2">
            {review.groups.length > 0 ? "Every other imported listing stays as its own product. " : ""}
            When you confirm, Mastore keeps all {review.waiting} imported listing{review.waiting === 1 ? "" : "s"} in
            sync: a sale anywhere updates stock everywhere.
          </p>
          <div className="mt-4">
            <Button type="submit">Confirm and start syncing</Button>
          </div>
        </Card>
      </form>
    </div>
  );
}
