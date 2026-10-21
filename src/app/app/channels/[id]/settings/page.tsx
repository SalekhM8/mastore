import { notFound } from "next/navigation";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, ButtonLink, Card, inputClass, labelClass, Notice, PageHeader } from "@/components/ui";
import { getChannelAccount } from "@/db/channel-accounts";
import { bufferFor } from "@/domain/ledger/buffer";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { requireWorkspace } from "@/lib/workspace";
import { saveShopDefaults } from "./actions";

/** eBay UK domestic services, codes as returned by GeteBayDetails (checked 8 Oct 2026). */
const EBAY_SERVICES: [string, string][] = [
  ["UK_RoyalMailSecondClassStandard", "Royal Mail 2nd Class"],
  ["UK_RoyalMailFirstClassStandard", "Royal Mail 1st Class"],
  ["UK_RoyalMail48", "Royal Mail 48"],
  ["UK_RoyalMail24", "Royal Mail 24"],
  ["UK_RoyalMailTracked", "Royal Mail Tracked 48"],
  ["UK_RoyalMailNextDay", "Royal Mail Tracked 24"],
  ["UK_RoyalMailSpecialDeliveryNextDay", "Royal Mail Special Delivery 1pm"],
  ["UK_myHermesDoorToDoorService", "Evri Tracked"],
  ["UK_PackLinkPostable", "Evri Postable"],
  ["UK_Yodel48", "InPost 48"],
  ["UK_DPDNextDay", "DPD Next Day"],
  ["UK_Parcelforce48", "Parcelforce 48"],
  ["UK_OtherCourier48", "Other 48 hour courier"],
  ["UK_CollectInPerson", "Collection in person"],
];

const WHEN: [string, string][] = [
  ["made_to_order", "Made to order"],
  ["2020_2026", "2020 to 2026"],
  ["2010_2019", "2010 to 2019"],
  ["2007_2009", "2007 to 2009"],
  ["2000_2006", "2000 to 2006 (vintage)"],
  ["1990s", "1990s (vintage)"],
  ["1980s", "1980s (vintage)"],
  ["1970s", "1970s (vintage)"],
  ["1960s", "1960s (vintage)"],
  ["1950s", "1950s (vintage)"],
  ["before_2007", "Varies, before 2007"],
];

export default async function ShopSettingsPage(props: PageProps<"/app/channels/[id]/settings">) {
  const { workspace, role } = await requireWorkspace();
  const { id } = await props.params;
  const sp = await props.searchParams;
  const row = await getChannelAccount(id);
  if (!row || row.workspace_id !== workspace.id) notFound();
  const d = (row.account_settings.defaults ?? {}) as Record<string, string>;
  const error = typeof sp.error === "string" ? sp.error : null;
  const welcome = sp.welcome === "1";
  const next = typeof sp.next === "string" ? sp.next : "";
  const s = row.account_settings as { instant_updates?: unknown; instant_updates_expire_at?: unknown };
  const instantUntil =
    s.instant_updates === true && typeof s.instant_updates_expire_at === "string"
      ? new Date(s.instant_updates_expire_at).toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "Europe/London",
        })
      : null;
  const label = CHANNEL_LABEL[row.channel];
  const field = (fid: string, text: string, control: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1">
      <label className={labelClass} htmlFor={fid}>
        {text}
      </label>
      {control}
      {hint ? <span className="t-small text-ink-2">{hint}</span> : null}
    </div>
  );
  const returns =
    d.ebay_returnsAccepted === "false"
      ? "none"
      : d.ebay_returnsWithin
        ? `${d.ebay_returnsWithin.replace("Days_", "")}_${d.ebay_returnsPaidBy ?? "Buyer"}`
        : "30_Buyer";
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        eyebrow={`${label} · ${row.display_name}`}
        title="Shop settings"
        description="Answered once for this shop. Every product you publish here uses them, so you never repeat them."
      />
      <ClearMessageParams />
      {welcome ? (
        <Notice>{`${label} is connected. Two minutes here and every product is ready to publish.`}</Notice>
      ) : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      <Card>
        <form action={saveShopDefaults} className="flex flex-col gap-5">
          <input type="hidden" name="accountId" value={row.id} />
          <input type="hidden" name="next" value={next} />
          {row.channel === "ebay" ? (
            <>
              {field(
                "ebay_shippingService",
                "Postage service",
                <select
                  id="ebay_shippingService"
                  name="ebay_shippingService"
                  defaultValue={d.ebay_shippingService ?? "UK_RoyalMailSecondClassStandard"}
                  className={inputClass}
                >
                  {EBAY_SERVICES.map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>,
              )}
              {field(
                "ebay_shippingCost",
                "Postage cost to the buyer (£)",
                <input
                  id="ebay_shippingCost"
                  name="ebay_shippingCost"
                  inputMode="decimal"
                  defaultValue={d.ebay_shippingCostMinor ? (Number(d.ebay_shippingCostMinor) / 100).toFixed(2) : "0.00"}
                  className={inputClass}
                />,
                "0.00 means free postage.",
              )}
              {field(
                "ebay_dispatchDays",
                "Dispatch within",
                <select
                  id="ebay_dispatchDays"
                  name="ebay_dispatchDays"
                  defaultValue={d.ebay_dispatchDays ?? "2"}
                  className={inputClass}
                >
                  {["0", "1", "2", "3", "4", "5", "10"].map((n) => (
                    <option key={n} value={n}>
                      {n === "0" ? "Same day" : `${n} working day${n === "1" ? "" : "s"}`}
                    </option>
                  ))}
                </select>,
              )}
              {field(
                "ebay_returns",
                "Returns",
                <select id="ebay_returns" name="ebay_returns" defaultValue={returns} className={inputClass}>
                  <option value="30_Buyer">30 days, buyer pays return postage</option>
                  <option value="30_Seller">30 days, free returns</option>
                  <option value="60_Seller">60 days, free returns</option>
                  <option value="14_Buyer">14 days, buyer pays return postage</option>
                  <option value="none">No returns</option>
                </select>,
                "Business sellers on eBay UK must accept returns for most items under consumer law.",
              )}
              {field(
                "ebay_postalCode",
                "Item location postcode",
                <input
                  id="ebay_postalCode"
                  name="ebay_postalCode"
                  defaultValue={d.ebay_postalCode ?? ""}
                  className={inputClass}
                  placeholder="B11 1LW"
                />,
              )}
            </>
          ) : row.channel === "etsy" ? (
            <>
              <p className="text-sm text-ink-2">
                Etsy asks these on every listing. Answer for most of what you sell; you can change them on a single
                product.
              </p>
              {field(
                "etsy_who_made",
                "Who makes your items?",
                <select
                  id="etsy_who_made"
                  name="etsy_who_made"
                  defaultValue={d.etsy_who_made ?? ""}
                  className={inputClass}
                  required
                >
                  <option value="">Choose</option>
                  <option value="i_did">I make them</option>
                  <option value="collective">A member of my shop</option>
                  <option value="someone_else">Another company or person</option>
                </select>,
              )}
              {field(
                "etsy_is_supply",
                "What do you sell?",
                <select
                  id="etsy_is_supply"
                  name="etsy_is_supply"
                  defaultValue={d.etsy_is_supply ?? ""}
                  className={inputClass}
                  required
                >
                  <option value="">Choose</option>
                  <option value="false">Finished products</option>
                  <option value="true">Craft supplies and tools</option>
                </select>,
              )}
              {field(
                "etsy_when_made",
                "When are they usually made?",
                <select
                  id="etsy_when_made"
                  name="etsy_when_made"
                  defaultValue={d.etsy_when_made ?? ""}
                  className={inputClass}
                  required
                >
                  <option value="">Choose</option>
                  {WHEN.map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>,
              )}
              <p className="t-small text-ink-2">
                Postage and returns come from your Etsy shop's own delivery profile and return policy.
              </p>
            </>
          ) : row.channel === "tiktok" ? (
            <>
              {field(
                "tiktok_weight_kg",
                "Usual parcel weight (kg)",
                <input
                  id="tiktok_weight_kg"
                  name="tiktok_weight_kg"
                  inputMode="decimal"
                  defaultValue={d.tiktok_weight_kg ?? "0.5"}
                  className={inputClass}
                  required
                />,
                "TikTok needs a weight on every product. You can change it on a single product.",
              )}
              {field(
                "tiktok_size_cm",
                "Usual parcel size (cm, length x width x height)",
                <input
                  id="tiktok_size_cm"
                  name="tiktok_size_cm"
                  defaultValue={d.tiktok_size_cm ?? "30 x 20 x 5"}
                  className={inputClass}
                  required
                />,
                "TikTok needs a parcel size on every product too. You can change it on a single product.",
              )}
              <p className="t-small text-ink-2">Postage and returns come from your TikTok Shop account settings.</p>
            </>
          ) : (
            <p className="text-sm text-ink-2">Postage and returns come from your {label} account settings.</p>
          )}
          <div className="flex flex-col gap-4 border-t border-line pt-5">
            <p className="text-sm text-ink-2">
              Price on {label}. Your product keeps one price; this shop shows it adjusted by this rule.
            </p>
            {field(
              "price_adjust_type",
              "Price rule",
              <select
                id="price_adjust_type"
                name="price_adjust_type"
                defaultValue={d.price_adjust_type ?? "none"}
                className={inputClass}
              >
                <option value="none">Same as my product price</option>
                <option value="percent">Add or take off a percentage</option>
                <option value="fixed">Add or take off a fixed amount (£)</option>
              </select>,
            )}
            {field(
              "price_adjust_value",
              "Amount",
              <input
                id="price_adjust_value"
                name="price_adjust_value"
                inputMode="decimal"
                defaultValue={
                  d.price_adjust_type === "fixed"
                    ? (Number(d.price_adjust_value ?? 0) / 100).toFixed(2)
                    : (d.price_adjust_value ?? "0")
                }
                className={inputClass}
              />,
              'For example 10 for +10%, or 1.50 for +£1.50. A minus number takes off. Ignored when the rule is "Same as my product price".',
            )}
            {field(
              "price_round",
              "Ending",
              <select id="price_round" name="price_round" defaultValue={d.price_round ?? "none"} className={inputClass}>
                <option value="none">Keep the price as it is</option>
                <option value="99">Round up to end in .99</option>
              </select>,
            )}
          </div>
          <div className="flex flex-col gap-4 border-t border-line pt-5">
            <p className="text-sm text-ink-2">
              Stock on {label}. Hold some back so your last items sell on shops that update straight away, and the same
              item is never sold twice.
            </p>
            {field(
              "stock_buffer",
              "Hold back",
              <input
                id="stock_buffer"
                name="stock_buffer"
                type="number"
                min={0}
                max={50}
                inputMode="numeric"
                defaultValue={String(bufferFor(row.channel, d))}
                className={inputClass}
              />,
              row.channel === "amazon"
                ? "Amazon takes 5 to 15 minutes to show a new number, so it holds back 1 by default: with 3 in stock, Amazon shows 2. One-off items are never held back."
                : "With 3 in stock and 1 held back, this shop shows 2. One-off items are never held back. 0 shows everything.",
            )}
          </div>
          <div>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </Card>
      {row.channel === "ebay" ? (
        <Card className="mt-6">
          <h2 className="text-[17px] font-semibold text-ink">Instant updates from eBay</h2>
          <p className="mt-1 text-ink-2">
            {instantUntil
              ? `On until ${instantUntil}. eBay tells Mastore about a sale the moment it happens, so stock moves on your other marketplaces within seconds.`
              : "Off. Mastore still checks eBay for sales every few minutes. With instant updates on, eBay tells Mastore about a sale the moment it happens."}
          </p>
          {role === "owner" ? (
            <ButtonLink href={`/connect/instant?account=${row.id}`} tone="secondary" className="mt-4">
              {instantUntil ? "Renew with eBay" : "Turn on with eBay"}
            </ButtonLink>
          ) : (
            <p className="mt-2 t-small text-ink-3">Only the workspace owner can turn this on.</p>
          )}
        </Card>
      ) : null}
      <p className="mt-6 t-small">
        <a href="/app/channels" className="font-semibold text-orange-600 underline-offset-4 hover:underline">
          Back to Marketplaces
        </a>
      </p>
    </div>
  );
}
