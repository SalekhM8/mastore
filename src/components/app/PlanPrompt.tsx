import Link from "next/link";
import { IconArrowRight } from "@/components/ui/icons";
import { ordersThisMonth } from "@/db/usage";
import { type BillingState, currentPlan } from "@/domain/billing";
import { PLANS, usage } from "@/domain/plans";

/**
 * The one billing nudge shown across the app: over (or near) the plan's orders this month, or a
 * trial with 3 days or fewer left and no plan chosen. Sync is never affected by either.
 */
export async function PlanPrompt({ workspaceId, billing }: { workspaceId: string; billing: BillingState }) {
  if (billing.exempt) return null;
  const now = new Date();
  const subscribed = billing.subscriptionId !== null && billing.status !== "cancelled";
  let text: string | null = null;
  if (!subscribed && billing.status === "trialing" && billing.trialEndsAt) {
    const days = Math.ceil((new Date(billing.trialEndsAt).getTime() - now.getTime()) / 86_400_000);
    if (days >= 0 && days <= 3) {
      text = `Your trial ends ${days <= 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}. Choose a plan to keep stock in sync.`;
    }
  }
  if (!text) {
    const plan = currentPlan(billing);
    const u = usage(plan, await ordersThisMonth(workspaceId, now));
    if (u.kind === "over") {
      text = `${u.used} orders this month, over ${PLANS[plan].name}'s ${u.limit}. Sync carries on; move to ${u.next?.name ?? "a bigger plan"} to stay within your plan.`;
    } else if (u.kind === "near" && subscribed) {
      text = `${u.used} of ${u.limit} orders used this month on ${PLANS[plan].name}.`;
    }
  }
  if (!text) return null;
  return (
    <Link
      href="/app/billing"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-field)] bg-orange-100 px-4 py-3 text-[15px] text-ink transition-colors hover:bg-orange-200"
    >
      <span className="font-semibold">{text}</span>
      <span className="inline-flex items-center gap-1 font-semibold text-orange-600">
        See plans <IconArrowRight size={16} />
      </span>
    </Link>
  );
}
