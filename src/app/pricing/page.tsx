import { SiteShell } from "@/components/marketing/Site";
import { ButtonLink } from "@/components/ui";
import { IconArrowRight, IconCheck } from "@/components/ui/icons";

export const metadata = { title: "Pricing" };

const INCLUDED = [
  "Every supported marketplace, no per-channel fees",
  "Unlimited listings and unlimited orders",
  "Stock sync across all channels within seconds",
  "Create once, publish everywhere",
  "Margin after fees, per item, per channel",
  "Sync page with every update and a plain-English reason for any failure",
  "Email support from the people who built it",
];

export default function PricingPage() {
  return (
    <SiteShell>
      <section className="mx-auto w-full max-w-6xl px-6 py-16">
        <div className="t-small font-medium text-orange-600">Pricing</div>
        <h1 className="t-h1 mt-2 text-orange-600">
          One plan. <span className="em">Every</span> channel.
        </h1>
        <p className="mt-4 max-w-xl text-[17px] text-ink-2">
          No tiers, no per-listing charges, no surprises when a marketplace changes its fees. That is our problem, not
          yours.
        </p>

        <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="card p-8 lg:col-span-2">
            <div className="flex flex-wrap items-end gap-3">
              <span className="tnum text-[72px] leading-none font-semibold tracking-[-0.03em] text-orange-600">
                £50
              </span>
              <span className="mb-3 text-ink-2">per month, plus VAT</span>
            </div>
            <p className="mt-2 text-sm text-ink-2">
              14 day free trial. Card required, cancel any time, nothing charged until day 15.
            </p>
            <ul className="mt-6 grid grid-cols-1 gap-3 text-[15px] text-ink sm:grid-cols-2">
              {INCLUDED.map((i) => (
                <li key={i} className="flex gap-2">
                  <IconCheck size={18} className="mt-0.5 flex-none text-orange-600" />
                  {i}
                </li>
              ))}
            </ul>
            <ButtonLink href="/signup" className="mt-8">
              Start the trial <IconArrowRight size={18} />
            </ButtonLink>
          </div>
          <div className="cta-banner p-8">
            <div className="relative t-small font-medium text-cream">Founding cohort</div>
            <h2 className="relative t-h4 mt-2">Ten sellers. Then the door closes for a while.</h2>
            <p className="relative mt-3 text-cream">
              The first ten UK sellers get the price locked for as long as they stay, a direct line to the founder, and
              a say in what gets built next.
            </p>
            <ButtonLink href="/contact" tone="cream" size="sm" className="relative mt-6">
              Ask about a place <IconArrowRight size={16} />
            </ButtonLink>
          </div>
        </div>

        <h2 className="t-h3 mt-20 text-ink">Questions people ask</h2>
        <dl className="mt-6 grid grid-cols-1 gap-4 text-[15px] sm:grid-cols-2">
          {[
            [
              "Which marketplaces?",
              "eBay today. Amazon, Depop, TikTok Shop, Etsy, OnBuy and Vinted Pro as each platform approves us, at no extra cost.",
            ],
            ["Do you take a cut of sales?", "No. Flat monthly fee. Your sales are yours."],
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
