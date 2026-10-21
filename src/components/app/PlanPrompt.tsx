import Link from "next/link";
import { openPortal } from "@/app/app/billing/actions";
import { IconArrowRight } from "@/components/ui/icons";
import { getWorkspaceBilling } from "@/db/billing";
import { ownerEmail } from "@/db/team";
import { ordersThisMonth } from "@/db/usage";
import { access, type BillingState, currentPlan, graceEndsAt, ukDate } from "@/domain/billing";
import { PLANS, usage } from "@/domain/plans";
import { isOwner } from "@/lib/mcp/session";
import { currentUser } from "@/lib/supabase/server";

const BAR =
  "mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-field)] bg-orange-100 px-4 py-3 text-[15px] text-ink";

/**
 * The one billing nudge shown across the app: a failed payment still in its grace period, over (or
 * near) the plan's orders this month, or a trial with 3 days or fewer left and no plan chosen. Sync
 * is never affected by any of them. Owners get a button; members are told who to ask, since only
 * the owner can change billing.
 */
export async function PlanPrompt({ workspaceId, billing }: { workspaceId: string; billing: BillingState }) {
  if (billing.exempt) return null;
  const now = new Date();
  const user = await currentUser();
  const owner = user ? await isOwner(workspaceId, user.id) : false;
  const ask = owner ? null : ((await ownerEmail(workspaceId)) ?? "the workspace owner");

  if (billing.status === "past_due") {
    const s = (await getWorkspaceBilling(workspaceId))?.settings?.billing_past_due_since;
    const since = typeof s === "string" ? new Date(s) : null;
    if (since && access(billing, now, since).kind === "ok") {
      const on = ukDate(since);
      const by = ukDate(graceEndsAt(since));
      return (
        <div className={BAR}>
          <span className="font-semibold">
            {owner
              ? `A payment failed on ${on}. Update your card by ${by} to keep using Mastore.`
              : `A payment failed on ${on}. Ask ${ask} to update the card by ${by} to keep using Mastore.`}
          </span>
          {owner ? (
            <form action={openPortal}>
              <button
                type="submit"
                className="inline-flex items-center gap-1 font-semibold text-orange-600 hover:underline"
              >
                Update card <IconArrowRight size={16} />
              </button>
            </form>
          ) : null}
        </div>
      );
    }
  }

  const subscribed = billing.subscriptionId !== null && billing.status !== "cancelled";
  let text: string | null = null;
  if (!subscribed && billing.status === "trialing" && billing.trialEndsAt) {
    const days = Math.ceil((new Date(billing.trialEndsAt).getTime() - now.getTime()) / 86_400_000);
    if (days >= 0 && days <= 3) {
      text = `Your trial ends ${days <= 0 ? "today" : `in ${days} day${days === 1 ? "" : "s"}`}. Choose a plan to keep stock in sync.`;
    }
  }
  if (!text) {
    const plan = currentPlan(billing, now);
    const u = usage(plan, await ordersThisMonth(workspaceId, now));
    if (u.kind === "over") {
      text = `${u.used} orders this month, over ${PLANS[plan].name}'s ${u.limit}. Sync carries on; move to ${u.next?.name ?? "a bigger plan"} to stay within your plan.`;
    } else if (u.kind === "near" && subscribed) {
      text = `${u.used} of ${u.limit} orders used this month on ${PLANS[plan].name}.`;
    }
  }
  if (!text) return null;
  if (!owner) {
    return (
      <div className={BAR}>
        <span className="font-semibold">{text}</span>
        <span className="t-small text-ink-2">Ask {ask} to choose a plan.</span>
      </div>
    );
  }
  return (
    <Link href="/app/billing" className={`${BAR} transition-colors hover:bg-orange-200`}>
      <span className="font-semibold">{text}</span>
      <span className="inline-flex items-center gap-1 font-semibold text-orange-600">
        See plans <IconArrowRight size={16} />
      </span>
    </Link>
  );
}
