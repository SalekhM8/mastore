import { notFound, redirect } from "next/navigation";
import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { canConnect, SHOP_ADDRESS } from "@/lib/launch";
import { requireOwner } from "@/lib/workspace";

/**
 * Shopify and WooCommerce: every seller's store has its own address, so the seller gives it before
 * being sent there to approve Mastore. The form goes to the connect start, which checks the address.
 */
export default async function ConnectShopPage(props: PageProps<"/connect/[channel]/shop">) {
  const { channel } = await props.params;
  if (channel !== "shopify" && channel !== "woocommerce") notFound();
  const { billing } = await requireOwner();
  if (!canConnect(channel, billing.exempt)) redirect("/app/channels");
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const given = typeof sp.shop === "string" ? sp.shop : "";
  const copy = SHOP_ADDRESS[channel];
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader eyebrow="Marketplaces" title={copy.title} description={copy.description} />
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={`/connect/${channel}/start`} method="get" className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <label className={labelClass} htmlFor="shop">
              {copy.label}
            </label>
            <input
              id="shop"
              name="shop"
              type="text"
              inputMode="url"
              required
              autoComplete="url"
              spellCheck={false}
              placeholder={copy.placeholder}
              defaultValue={given}
              className={inputClass}
            />
            <span className="t-small text-ink-2">{copy.hint}</span>
          </div>
          <div className="flex items-center justify-between gap-3 pt-2">
            <a href="/app/channels" className="text-sm text-ink-2 hover:text-ink">
              Cancel
            </a>
            <Button type="submit">Continue</Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
