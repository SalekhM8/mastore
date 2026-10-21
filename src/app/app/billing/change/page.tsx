import { redirect } from "next/navigation";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { Button, ButtonLink, Card, Notice, PageHeader } from "@/components/ui";
import { listMembers, listOpenInvites } from "@/db/team";
import { ordersThisMonth } from "@/db/usage";
import { changeTerms, currentPlan, trialRunning, ukDate } from "@/domain/billing";
import { downgradeLosses, type Interval, isPlanId, PLANS, pounds, seatCuts } from "@/domain/plans";
import { requireOwner } from "@/lib/workspace";
import { changePlan } from "../actions";

/**
 * Confirm a plan change. A downgrade lists exactly what goes, and who, before anything happens; the
 * charge sentence comes from the same rule the action bills by (domain/billing.ts changeTerms).
 */
export default async function ChangePlanPage(props: PageProps<"/app/billing/change">) {
  const { workspace, billing } = await requireOwner({ gate: false });
  const sp = await props.searchParams;
  const to = sp.plan;
  const interval: Interval = sp.interval === "year" ? "year" : "month";
  const error = typeof sp.error === "string" ? sp.error : null;
  if (!isPlanId(to) || !billing.subscriptionId) redirect("/app/billing");
  if (to === billing.plan && interval === billing.interval) redirect("/app/billing");

  const now = new Date();
  const from = PLANS[billing.plan];
  const next = PLANS[to];
  const [members, invites, orders] = await Promise.all([
    listMembers(workspace.id),
    listOpenInvites(workspace.id, now),
    ordersThisMonth(workspace.id, now),
  ]);
  // Newest first, as enforcePlan removes them.
  const cut = seatCuts({
    seats: next.seats,
    owners: members.filter((m) => m.role === "owner").length,
    members: members.filter((m) => m.role !== "owner").reverse(),
    invites: [...invites].reverse(),
  });
  const trial = trialRunning(billing, now);
  // In a trial the seller has Growth (or more) now; what they lose is measured from that.
  const losses = downgradeLosses(currentPlan(billing, now), to, members.length, {
    removed: cut.removed.map((m) => m.email ?? "a member"),
    invitesCancelled: cut.invitesCancelled.map((i) => i.email),
    ordersThisMonth: orders,
  });
  const terms = changeTerms({
    from: { plan: billing.plan, interval: billing.interval },
    to: { plan: to, interval },
    trialing: billing.status === "trialing",
    trialEndsAt: billing.trialEndsAt,
  });
  const price = interval === "year" ? `${pounds(next.yearly)} a year` : `${pounds(next.monthly)} a month`;

  return (
    <div className="mx-auto max-w-xl">
      <PageHeader eyebrow="Billing" title={`Switch to ${next.name}`} />
      <ClearMessageParams />
      {error ? <Notice kind="error">{error}</Notice> : null}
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
        <p className="mt-5 text-sm text-ink">{terms.text}</p>
        {losses.length > 0 ? (
          <div className="mt-5 rounded-[var(--radius-field)] bg-bad-tint p-4 text-[15px] text-bad-ink">
            <p className="font-semibold">
              {trial && billing.trialEndsAt
                ? `Your trial keeps its features until ${ukDate(new Date(billing.trialEndsAt))}. Then you will lose:`
                : "You will lose:"}
            </p>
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
