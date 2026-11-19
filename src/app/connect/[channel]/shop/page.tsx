import { notFound, redirect } from "next/navigation";
import { Button, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { canConnect } from "@/lib/launch";
import { requireOwner } from "@/lib/workspace";

/**
 * Shopify and WooCommerce: every seller's store has its own address, so the seller gives it before
 * being sent there to approve Mastore. The form goes to the connect start, which checks the address.
 */
const COPY = {
  shopify: {
    title: "Connect Shopify",
    description: "Shopify asks you to approve Mastore on your own store. Enter its address to go there.",
    label: "Store address",
    placeholder: "your-store.myshopify.com",
    hint: "Your myshopify.com address, found in Shopify under Settings → Domains. Your store name on its own works too.",
  },
  woocommerce: {
    title: "Connect WooCommerce",
    description:
      "WooCommerce asks you to approve Mastore on your own website. Enter your shop's address to go there; you will need to sign in to WordPress as an administrator.",
    label: "Shop address",
    placeholder: "https://www.your-shop.co.uk",
    hint: "The address your shop is on. It must start with https:// (a secure site).",
  },
} as const;

export default async function ConnectShopPage(props: PageProps<"/connect/[channel]/shop">) {
  const { channel } = await props.params;
  if (channel !== "shopify" && channel !== "woocommerce") notFound();
  const { billing } = await requireOwner();
  if (!canConnect(channel, billing.exempt)) redirect("/app/channels");
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const given = typeof sp.shop === "string" ? sp.shop : "";
  const copy = COPY[channel];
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
