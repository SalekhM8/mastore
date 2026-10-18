import { redirect } from "next/navigation";
import { Button, ButtonLink, Card, PageHeader } from "@/components/ui";
import { memberCount } from "@/db/usage";
import { downgradeLosses, type Interval, isPlanId, PLAN_ORDER, PLANS, pounds } from "@/domain/plans";
import { requireOwner } from "@/lib/workspace";
import { changePlan } from "../actions";

/** Confirm a plan change. A downgrade lists exactly what goes before anything happens. */
export default async function ChangePlanPage(props: PageProps<"/app/billing/change">) {
  const { workspace, billing } = await requireOwner({ gate: false });
  const sp = await props.searchParams;
  const to = sp.plan;
  const interval: Interval = sp.interval === "year" ? "year" : "month";
  if (!isPlanId(to) || !billing.subscriptionId) redirect("/app/billing");
  if (to === billing.plan && interval === billing.interval) redirect("/app/billing");

  const from = PLANS[billing.plan];
  const next = PLANS[to];
  const members = await memberCount(workspace.id);
  const losses = downgradeLosses(billing.plan, to, members);
  const up = PLAN_ORDER.indexOf(to) > PLAN_ORDER.indexOf(billing.plan);
  const trialing = billing.status === "trialing";
  const price = interval === "year" ? `${pounds(next.yearly)} a year` : `${pounds(next.monthly)} a month`;

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader eyebrow="Billing" title={`Switch to ${next.name}`} />
      <Card>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-[15px]">
          <dt className="text-ink-2">Now</dt>
          <dd className="text-ink">
            {from.name}, billed {billing.interval === "year" ? "yearly" : "monthly"}
          </dd>
          <dt className="text-ink-2">New</dt>
          <dd className="font-semibold text-ink">
            {next.name}, {price}
          </dd>
          <dt className="text-ink-2">Orders</dt>
          <dd className="text-ink">
            {next.orderLimit === null ? "Unlimited" : `Up to ${next.orderLimit.toLocaleString("en-GB")} a month`}
          </dd>
        </dl>
        <p className="mt-5 text-sm text-ink">
          {trialing
            ? "You are still in your trial, so nothing is charged now. The new price starts when the trial ends."
            : up
              ? "You are charged the difference for the rest of this billing period today."
              : "The change happens now. The unused part of what you paid comes off your next invoice."}
        </p>
        {losses.length > 0 ? (
          <div className="mt-5 rounded-[var(--radius-field)] bg-bad-tint p-4 text-[15px] text-bad-ink">
            <p className="font-semibold">You will lose:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {losses.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <form action={changePlan} className="mt-6 flex flex-wrap gap-3">
          <input type="hidden" name="plan" value={to} />
          <input type="hidden" name="interval" value={interval} />
          <Button type="submit" tone={losses.length > 0 ? "danger" : "primary"}>
            Switch to {next.name}
          </Button>
          <ButtonLink href="/app/billing" tone="tertiary">
            Keep {from.name}
          </ButtonLink>
        </form>
      </Card>
    </div>
  );
}
