/**
 * Billing state rules. Pure: no Stripe, no database. The workspace row carries what Stripe last
 * told us; these functions decide what that means for access.
 */

import { closureDue, closureRequestedAt } from "./account";
import { effectivePlan, type Interval, PLAN_ORDER, PLANS, type PlanId, pounds, TRIAL_PLAN } from "./plans";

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

/** Stripe still says trialing and the trial's end is ahead: trial features stay whatever plan was chosen. */
export function trialRunning(state: BillingState, now: Date): boolean {
  return (
    state.status === "trialing" && state.trialEndsAt !== null && new Date(state.trialEndsAt).getTime() > now.getTime()
  );
}

/**
 * The plan that decides access now: Pro when exempt, Growth during a trial without a subscription.
 * A seller who chose a smaller plan during the trial keeps Growth until the trial ends; the chosen
 * plan takes over when Stripe moves the subscription off trialing (or the trial end passes).
 */
export function currentPlan(state: BillingState, now: Date = new Date()): PlanId {
  const plan = effectivePlan({ plan: state.plan, subscribed: state.subscriptionId !== null, exempt: state.exempt });
  if (!state.exempt && trialRunning(state, now) && PLAN_ORDER.indexOf(plan) < PLAN_ORDER.indexOf(TRIAL_PLAN))
    return TRIAL_PLAN;
  return plan;
}

function priceLine(state: BillingState): string {
  const p = PLANS[state.plan];
  return state.interval === "year" ? `${pounds(p.yearly)} a year` : `${pounds(p.monthly)} a month`;
}

/** Unpaid invoices get this long before the app locks. Sync keeps running throughout. */
export const PAST_DUE_GRACE_DAYS = 7;

/** The moment a past-due workspace locks. */
export function graceEndsAt(pastDueSince: Date): Date {
  return new Date(pastDueSince.getTime() + PAST_DUE_GRACE_DAYS * 86_400_000);
}

/**
 * Access read from the workspace's stored settings: the date a payment first failed, and a closure
 * the owner asked for. A workspace waiting to close keeps working until its closure date, as the
 * Account page promises, even if its last paid period or its trial ends first.
 */
export function accessFor(
  state: BillingState,
  now: Date,
  settings: Readonly<Record<string, unknown>> | null | undefined,
): Access {
  if (cardFirstPending(state, settings)) return { kind: "locked", reason: "card_first" };
  const closing = closureRequestedAt(settings ?? null);
  if (closing && !closureDue(closing, now)) return { kind: "ok" };
  const since = settings?.billing_past_due_since;
  return access(state, now, typeof since === "string" ? new Date(since) : null);
}

/** The free trial for a workspace that must add a card before anything else (settings.card_first). */
export const CARD_FIRST_TRIAL_DAYS = 7;

/**
 * A workspace made since the card-first change (settings.card_first) that has not started its trial
 * with a card yet. Nothing in the app is open to it until it does; the Billing page is its first step.
 * Founder and test (exempt) workspaces never wait. A subscription that later ends is the ordinary
 * "cancelled" lock, not this.
 */
export function cardFirstPending(
  state: BillingState,
  settings: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
  return settings?.card_first === true && !state.exempt && !state.subscriptionId && state.status === "trialing";
}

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
  | {
      readonly kind: "locked";
      /** card_first: a new workspace that has not added its card yet, so its trial has not started. */
      readonly reason: "card_first" | "trial_over" | "past_due" | "cancelled" | "paused";
    };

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
      const graceEnds = graceEndsAt(pastDueSince ?? now).getTime();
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

/**
 * Moving an existing subscription to another plan or interval: whether Stripe charges straight away
 * (billing/actions.ts changePlan uses `chargeNow` for proration) and the sentence the change page
 * shows, so the two can never disagree. A rise in tier, or monthly to yearly on the same plan,
 * is charged now. Any change of interval moves the billing date to today, so Stripe invoices at once
 * with the unused part of the old period taken off.
 */
export function changeTerms(input: {
  from: { plan: PlanId; interval: Interval | null };
  to: { plan: PlanId; interval: Interval };
  trialing: boolean;
  trialEndsAt: string | null;
}): { chargeNow: boolean; text: string } {
  const { from, to } = input;
  const chargeNow =
    PLAN_ORDER.indexOf(to.plan) > PLAN_ORDER.indexOf(from.plan) || (to.plan === from.plan && to.interval === "year");
  const next = PLANS[to.plan];
  const price = to.interval === "year" ? `${pounds(next.yearly)} a year` : `${pounds(next.monthly)} a month`;
  if (input.trialing) {
    const end = input.trialEndsAt ? ` on ${ukDate(new Date(input.trialEndsAt))}` : "";
    return {
      chargeNow,
      text: `You are still in your trial, so nothing is charged now. ${next.name} at ${price} starts when the trial ends${end}.`,
    };
  }
  if (from.interval !== null && from.interval !== to.interval) {
    const first = to.interval === "year" ? pounds(next.yearly) : pounds(next.monthly);
    return {
      chargeNow,
      text: `Your billing date moves to today. You are charged ${first} now for the first ${to.interval} of ${next.name}, less the unused part of what you already paid. Any credit left over comes off later invoices.`,
    };
  }
  return chargeNow
    ? { chargeNow, text: "You are charged the difference for the rest of this billing period today." }
    : { chargeNow, text: "The change happens now. The unused part of what you paid comes off your next invoice." };
}

/** "Monday 2 November", UK time. */
export function ukDate(d: Date): string {
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" });
}
