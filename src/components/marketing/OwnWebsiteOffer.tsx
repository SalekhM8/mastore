import { ButtonLink } from "@/components/ui";
import { IconArrowRight, IconCheck } from "@/components/ui/icons";
import { PLANS, pounds } from "@/domain/plans";

/** One-off set-up fee for connecting a seller's own website, in pence. Agreed in docs/master-plan.md section 3. */
export const OWN_WEBSITE_SETUP = 30000;

const CONTACT =
  "mailto:hello@mastorehq.com?subject=Connect%20my%20own%20website&body=My%20website%3A%20%0AWhat%20it%20runs%20on%20(if%20you%20know)%3A%20";

/**
 * The seller's own website: WooCommerce and Wix connect self-serve on every plan; any other site is the
 * done-for-you offer below. Shown on the landing and pricing pages.
 */
export function OwnWebsiteOffer() {
  return (
    <div className="card flex flex-col gap-6 p-7 lg:flex-row lg:items-center lg:justify-between">
      <div className="max-w-2xl">
        <div className="t-small font-medium text-orange-600">Your own website</div>
        <h3 className="t-h3 mt-2 text-ink">Sell on your own site too?</h3>
        <p className="mt-2 text-ink-2">
          WooCommerce and Wix sites connect in a couple of minutes, on every plan, like any marketplace. Built on
          something else? Tell us about it and we do the set-up, so its stock stays in step with your marketplaces.
        </p>
        <ul className="mt-4 space-y-2 text-[15px] text-ink">
          {[
            `Any other site: ${pounds(OWN_WEBSITE_SETUP)} one-off set-up, done by us`,
            `On the ${PLANS.pro.name} plan (${pounds(PLANS.pro.monthly)} a month)`,
            "We check your site first and tell you if we can connect it, before you pay anything",
          ].map((t) => (
            <li key={t} className="flex gap-2">
              <IconCheck size={18} className="mt-0.5 flex-none text-orange-600" />
              {t}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex-none">
        <ButtonLink href={CONTACT} tone="secondary">
          Talk to us <IconArrowRight size={18} />
        </ButtonLink>
      </div>
    </div>
  );
}
