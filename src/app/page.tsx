import { Mark } from "@/components/brand/Logo";
import { ComingSoonChip } from "@/components/marketing/ComingSoon";
import { OwnWebsiteOffer } from "@/components/marketing/OwnWebsiteOffer";
import { SiteShell } from "@/components/marketing/Site";
import { ButtonLink, ChannelChip, CtaBanner } from "@/components/ui";
import { IconArrowRight, IconBox, IconChart, IconSync, IconTag } from "@/components/ui/icons";
import { tiktokPublished } from "@/lib/launch";

const CHANNELS = ["ebay", "amazon", "etsy", "woocommerce", "storefront"] as const;

const PILLARS = [
  {
    icon: IconBox,
    title: "Describe it once",
    body: "One product form. Mastore works out each marketplace's category and required details from what you already typed.",
  },
  {
    icon: IconSync,
    title: "Stop selling the same item twice",
    body: "A sale anywhere takes the item off everywhere else, usually within seconds. Amazon is slower to update, so it holds back your last unit by default.",
  },
  {
    icon: IconTag,
    title: "Control every channel",
    body: "Stock, price, photos, edits, returns and removals, all from Mastore.",
  },
  {
    icon: IconChart,
    title: "Nothing silent",
    body: "Every update Mastore sends has a plain-English status. If a marketplace says no, you see why and how to fix it.",
  },
];

const STEPS = [
  ["Connect", "Sign in to each marketplace once. Mastore imports what you already sell."],
  ["Set shop defaults", "Postage, returns and dispatch time, asked once per shop, never per product."],
  ["Publish", "Tick the marketplaces, press Publish. From then on a sale anywhere updates the rest."],
] as const;

export default function Home() {
  const tiktok = tiktokPublished();
  return (
    <SiteShell>
      {/* Tells search engines the company, its site and its logo (shown beside search results). */}
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static JSON-LD with no user input
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Organization",
            name: "Mastore",
            legalName: "Salekh Ventures Ltd",
            url: "https://mastorehq.com",
            logo: "https://mastorehq.com/brand/mark-512.png",
          }),
        }}
      />
      {/* Hero: the board's typography lock-up. */}
      <section className="relative mx-auto w-full max-w-6xl px-6 pt-20 pb-16 sm:pt-28">
        <div className="pointer-events-none absolute top-28 right-6 hidden lg:block" aria-hidden="true">
          <Mark size={220} />
        </div>
        <h1 className="t-h1 max-w-4xl text-orange-600">
          Manage <span className="em">everything</span>
          <br />
          from one place.
        </h1>
        <p className="mt-6 max-w-xl text-[18px] leading-7 text-ink-2">
          List, sync and grow across{" "}
          <strong className="font-semibold text-ink">
            {tiktok
              ? "eBay, Amazon, Etsy, TikTok Shop, WooCommerce and Wix"
              : "eBay, Amazon, Etsy, WooCommerce and Wix"}
          </strong>
          {tiktok ? "" : ", with TikTok Shop coming soon"}. One catalogue, one stock count, every marketplace.
        </p>
        <div className="mt-10 flex flex-wrap gap-3">
          <ButtonLink href="/signup">
            Start free for 14 days <IconArrowRight size={18} />
          </ButtonLink>
          <ButtonLink href="/pricing" tone="secondary">
            See pricing <IconArrowRight size={18} />
          </ButtonLink>
        </div>
        <div className="mt-12 flex flex-wrap gap-2">
          {CHANNELS.map((c) => (
            <ChannelChip key={c} channel={c} label />
          ))}
          {tiktok ? <ChannelChip channel="tiktok" label /> : <ComingSoonChip channel="tiktok" />}
          <ComingSoonChip channel="shopify" />
        </div>
      </section>

      {/* Pillars */}
      <section className="mx-auto w-full max-w-6xl px-6 py-16">
        <div className="t-small font-medium text-orange-600">What it does</div>
        <h2 className="t-h2 mt-2 max-w-3xl text-ink">
          Sell <span className="em">everywhere.</span> Run it from one place.
        </h2>
        <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {PILLARS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="card p-7">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-[12px] bg-orange-100 text-orange-600">
                <Icon size={22} />
              </span>
              <h3 className="t-h4 mt-5 text-ink">{title}</h3>
              <p className="mt-2 text-ink-2">{body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section className="mx-auto w-full max-w-6xl px-6 py-16">
        <div className="t-small font-medium text-orange-600">How it works</div>
        <h2 className="t-h2 mt-2 text-ink">Three steps. Then stock looks after itself.</h2>
        <ol className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {STEPS.map(([t, b], i) => (
            <li key={t} className="card p-7">
              <div className="tnum t-h3 text-orange-600">0{i + 1}</div>
              <h3 className="t-h4 mt-3 text-ink">{t}</h3>
              <p className="mt-2 text-ink-2">{b}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mx-auto w-full max-w-6xl px-6 pb-8">
        <OwnWebsiteOffer />
      </section>

      <section className="mx-auto w-full max-w-6xl px-6 pt-8">
        <CtaBanner
          eyebrow="From £25 a month · 14 days free"
          title={
            <>
              List once.
              <br />
              Sell <span className="font-bold italic">everywhere.</span>
            </>
          }
          body="Manage all your marketplaces from one place."
          action={
            <ButtonLink href="/signup" tone="cream">
              Get started <IconArrowRight size={18} />
            </ButtonLink>
          }
        />
      </section>
    </SiteShell>
  );
}
