/**
 * Billing state rules. Pure: no Stripe, no database. The workspace row carries what Stripe last
 * told us; these functions decide what that means for access.
 */

import { effectivePlan, type Interval, PLANS, type PlanId, pounds } from "./plans";

export type BillingStatus = "trialing" | "active" | "past_due" | "cancelled" | "paused";

export interface BillingState {
  readonly status: BillingStatus;
  readonly subscriptionId: string | null;
  readonly trialEndsAt: string | null;
  /** feature_flags.billing_exempt: founder and test workspaces. */
  readonly exempt: boolean;
  /** The plan Stripe last confirmed (Growth until a subscription exists). */
  readonly plan: PlanId;
  readonly interval: Interval | null;
}

/** The workspace columns billing reads, as any query returns them. */
export interface BillingColumns {
  readonly billing_status: BillingStatus;
  readonly stripe_subscription_id: string | null;
  readonly trial_ends_at: string | Date | null;
  readonly feature_flags: Record<string, unknown> | null;
  readonly plan: PlanId | null;
  readonly billing_interval: Interval | null;
}

export const BILLING_COLUMNS =
  "billing_status, stripe_subscription_id, trial_ends_at, feature_flags, plan, billing_interval" as const;

export function billingState(row: BillingColumns): BillingState {
  const t = row.trial_ends_at;
  return {
    status: row.billing_status,
    subscriptionId: row.stripe_subscription_id,
    trialEndsAt: t === null ? null : typeof t === "string" ? new Date(t).toISOString() : t.toISOString(),
    exempt: row.feature_flags?.billing_exempt === true,
    plan: row.plan ?? "growth",
    interval: row.billing_interval,
  };
}

/** The plan that decides access now: Pro when exempt, Growth during a trial without a subscription. */
export function currentPlan(state: BillingState): PlanId {
  return effectivePlan({ plan: state.plan, subscribed: state.subscriptionId !== null, exempt: state.exempt });
}

function priceLine(state: BillingState): string {
  const p = PLANS[state.plan];
  return state.interval === "year" ? `${pounds(p.yearly)} a year` : `${pounds(p.monthly)} a month`;
}

/** Unpaid invoices get this long before the app locks. Sync keeps running throughout. */
export const PAST_DUE_GRACE_DAYS = 7;

/** Once the app locks, stock stays in sync this long, then sync stops until there is a plan again. */
export const SYNC_STOP_DAYS = 7;

export function syncStopsAt(lockedSince: Date): Date {
  return new Date(lockedSince.getTime() + SYNC_STOP_DAYS * 86_400_000);
}

/**
 * What the hourly sync-stop pass does for one workspace, from whether it is locked now and what was
 * recorded before. Pure. "warn" starts the countdown, "stop" ends sync, "resume" clears both.
 */
export function syncStopStep(input: {
  locked: boolean;
  lockedSince: Date | null;
  stopped: boolean;
  now: Date;
}): "none" | "warn" | "stop" | "resume" {
  if (!input.locked) return input.lockedSince || input.stopped ? "resume" : "none";
  if (!input.lockedSince) return "warn";
  if (!input.stopped && syncStopsAt(input.lockedSince).getTime() <= input.now.getTime()) return "stop";
  return "none";
}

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
  // A trial with no end date is over: it never runs forever by accident.
  const trialOver = state.trialEndsAt === null || new Date(state.trialEndsAt).getTime() <= now.getTime();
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
      if (!state.subscriptionId && trial && trial.getTime() <= now.getTime())
        return "Your trial has ended. Choose a plan to keep using Mastore.";
      if (!state.subscriptionId)
        return days !== null
          ? `Trial: ${days} day${days === 1 ? "" : "s"} left. Choose a plan to keep access after it ends.`
          : "Trial. Choose a plan to continue.";
      return days !== null
        ? `Trial: ${days} day${days === 1 ? "" : "s"} left. ${PLANS[state.plan].name}, ${priceLine(state)}, starts when it ends.`
        : "Trial with card on file.";
    case "active":
      return `${PLANS[state.plan].name}, ${priceLine(state)}.`;
    case "past_due":
      return `Payment failed. Update your card within ${PAST_DUE_GRACE_DAYS} days to keep access.`;
    case "paused":
      return "Paused. Resume from the billing portal.";
    default:
      return "Cancelled. Choose a plan to continue.";
  }
}
