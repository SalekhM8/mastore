import { OwnWebsiteOffer } from "@/components/marketing/OwnWebsiteOffer";
import { IntervalSwitch, PlanCards } from "@/components/marketing/PlanCards";
import { SiteShell } from "@/components/marketing/Site";
import { ButtonLink } from "@/components/ui";
import { IconArrowRight } from "@/components/ui/icons";
import { type Interval, PLANS } from "@/domain/plans";
import { tiktokPublished } from "@/lib/launch";

export const metadata = { title: "Pricing" };

export default async function PricingPage(props: PageProps<"/pricing">) {
  const sp = await props.searchParams;
  const interval: Interval = sp.interval === "year" ? "year" : "month";
  const marketplaces = tiktokPublished()
    ? "eBay, Amazon, Etsy, TikTok Shop, WooCommerce and Wix, on every plan."
    : "eBay, Amazon, Etsy, WooCommerce and Wix, on every plan. TikTok Shop is coming soon, at no extra cost.";

  return (
    <SiteShell>
      <section className="mx-auto w-full max-w-6xl px-6 py-16">
        <div className="t-small font-medium text-orange-600">Pricing</div>
        <h1 className="t-h1 mt-2 text-orange-600">
          Pay for your <span className="em">orders,</span> not your channels.
        </h1>
        <p className="mt-4 max-w-xl text-[17px] text-ink-2">
          Every plan includes every marketplace we support. 7 days free. Card needed to start, nothing taken until day
          8, cancel any time.
        </p>

        <div className="mt-10 mb-6">
          <IntervalSwitch interval={interval} href={(i) => (i === "year" ? "/pricing?interval=year" : "/pricing")} />
        </div>
        <PlanCards
          interval={interval}
          action={(id) => (
            <ButtonLink href="/signup" tone={id === "growth" ? "primary" : "secondary"} className="w-full">
              Start free <IconArrowRight size={18} />
            </ButtonLink>
          )}
        />
        <p className="mt-4 t-small text-ink-2">
          Order limits count orders on your connected marketplaces in a calendar month. Every plan has the home
          dashboard and the Sales page. {PLANS.starter.name} suits most sellers starting out. Not sure? Start the trial:
          Mastore shows your orders each month on the Billing page, so you can pick the plan that fits.
        </p>

        <div className="mt-10">
          <OwnWebsiteOffer />
        </div>

        <h2 className="t-h3 mt-20 text-ink">Questions people ask</h2>
        <dl className="mt-6 grid grid-cols-1 gap-4 text-[15px] sm:grid-cols-2">
          {[
            ["Which marketplaces?", marketplaces],
            [
              "What counts as an order?",
              "One purchase on any connected marketplace that includes an item Mastore manages, counted per calendar month. Going over your plan's limit never stops syncing: we ask you to move up.",
            ],
            ["Do you take a cut of sales?", "No. A flat monthly or yearly price. Your sales are yours."],
            [
              "What happens when the trial ends?",
              "You choose your plan and add a card when you start, and nothing is taken for 7 days. On day 8 your plan starts and the first payment is taken. Cancel before then and you pay nothing. Your listings stay exactly where they are either way.",
            ],
            [
              "What happens to my listings if I leave?",
              "Nothing. Mastore only ever changes what you tell it to. Cancel and your listings stay exactly where they are.",
            ],
            [
              "Is my marketplace login safe?",
              "You never give us a password. Each marketplace asks you to authorise Mastore directly, and the token it gives us is encrypted at rest.",
            ],
          ].map(([q, a]) => (
            <div key={q} className="card p-6">
              <dt className="font-semibold text-ink">{q}</dt>
              <dd className="mt-1 text-ink-2">{a}</dd>
            </div>
          ))}
        </dl>
      </section>
    </SiteShell>
  );
}
