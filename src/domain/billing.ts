/**
 * Billing state rules. Pure: no Stripe, no database. The workspace row carries what Stripe last
 * told us; these functions decide what that means for access.
 */

export type BillingStatus = "trialing" | "active" | "past_due" | "cancelled" | "paused";

export interface BillingState {
  readonly status: BillingStatus;
  readonly subscriptionId: string | null;
  readonly trialEndsAt: string | null;
  /** feature_flags.billing_exempt: founder and test workspaces. */
  readonly exempt: boolean;
}

/** Unpaid invoices get this long before the app locks. Sync keeps running throughout. */
export const PAST_DUE_GRACE_DAYS = 7;

export type Access =
  | { readonly kind: "ok" }
  | { readonly kind: "needs_card"; readonly trialEndsAt: string | null }
  | { readonly kind: "locked"; readonly reason: "trial_over" | "past_due" | "cancelled" | "paused" };

/** Stripe's subscription.status to ours. Anything unknown is treated as unpaid, never as paid. */
export function fromStripeStatus(s: string): BillingStatus {
  switch (s) {
    case "trialing":
      return "trialing";
    case "active":
      return "active";
    case "past_due":
    case "unpaid":
    case "incomplete":
      return "past_due";
    case "paused":
      return "paused";
    default:
      return "cancelled";
  }
}

export function access(state: BillingState, now: Date, pastDueSince?: Date | null): Access {
  if (state.exempt) return { kind: "ok" };
  const trialOver = state.trialEndsAt !== null && new Date(state.trialEndsAt).getTime() <= now.getTime();
  if (!state.subscriptionId) {
    if (state.status === "trialing" && !trialOver) return { kind: "needs_card", trialEndsAt: state.trialEndsAt };
    return { kind: "locked", reason: "trial_over" };
  }
  switch (state.status) {
    case "trialing":
    case "active":
      return { kind: "ok" };
    case "past_due": {
      const since = pastDueSince ?? now;
      const graceEnds = since.getTime() + PAST_DUE_GRACE_DAYS * 86_400_000;
      return now.getTime() < graceEnds ? { kind: "ok" } : { kind: "locked", reason: "past_due" };
    }
    case "paused":
      return { kind: "locked", reason: "paused" };
    default:
      return { kind: "locked", reason: "cancelled" };
  }
}

export function describe(state: BillingState, now: Date): string {
  if (state.exempt) return "Founding account. Nothing to pay.";
  const trial = state.trialEndsAt ? new Date(state.trialEndsAt) : null;
  const days = trial ? Math.max(0, Math.ceil((trial.getTime() - now.getTime()) / 86_400_000)) : null;
  switch (state.status) {
    case "trialing":
      if (!state.subscriptionId)
        return days !== null
          ? `Trial: ${days} day${days === 1 ? "" : "s"} left. Add a card to keep access after it ends.`
          : "Trial. Add a card to continue.";
      return days !== null
        ? `Trial: ${days} day${days === 1 ? "" : "s"} left. Your card is charged £50 when it ends.`
        : "Trial with card on file.";
    case "active":
      return "Active. £50 a month.";
    case "past_due":
      return `Payment failed. Update your card within ${PAST_DUE_GRACE_DAYS} days to keep access.`;
    case "paused":
      return "Paused. Resume from the billing portal.";
    default:
      return "Cancelled. Start a new subscription to continue.";
  }
}
