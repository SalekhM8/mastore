/**
 * Which trial and plan emails are due for a workspace. Pure. Each email has a window, so a workspace
 * that existed before an email was introduced is never sent a late copy, and a missed hourly run
 * still catches up. The job records each send once (email_sends), so "due" never means "send twice".
 * The emails and their purpose: docs/master-plan.md section 4, Gates 2 and 3.
 */

import { graceEndsAt } from "./billing";
import { monthStartUk, type PlanId, usage } from "./plans";

export type LifecycleKind =
  | "trial_day1_call"
  | "trial_day2_nudge"
  | "trial_day10_question"
  | "trial_ending"
  | "trial_ended"
  | "paid_day30_question"
  | `over_limit_${string}`
  | `payment_failed_${string}`
  | `payment_reminder_${string}`;

export interface LifecycleFacts {
  readonly createdAt: Date;
  readonly trialEndsAt: Date | null;
  readonly status: "trialing" | "active" | "past_due" | "cancelled" | "paused";
  readonly subscribed: boolean;
  readonly exempt: boolean;
  readonly plan: PlanId;
  readonly connectedMarketplaces: number;
  readonly ordersThisMonth: number;
  readonly sent: ReadonlySet<string>;
  /**
   * settings.card_first: made since the card-first change, so its trial starts with a card (a
   * subscription in Stripe's trial) rather than without one.
   */
  readonly cardFirst?: boolean;
  /** settings.billing_past_due_since: when the current unpaid spell began. */
  readonly pastDueSince?: Date | null;
}

const H = 3_600_000;
const D = 24 * H;

function within(now: Date, from: number, to: number): boolean {
  const t = now.getTime();
  return t >= from && t < to;
}

/** "2026-10" for the UK month containing `now`. */
export function monthKey(now: Date): string {
  const start = new Date(monthStartUk(now).getTime() + 12 * H);
  return `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function dueEmails(f: LifecycleFacts, now: Date): LifecycleKind[] {
  if (f.exempt) return [];
  const out: LifecycleKind[] = [];
  const c = f.createdAt.getTime();
  // A card-first trial is a subscription in Stripe's trial; before the card it has not started.
  const inTrial = f.status === "trialing" && (f.cardFirst ? true : !f.subscribed);
  const trialStarted = !f.cardFirst || f.subscribed;

  if (inTrial && within(now, c + 2 * H, c + 3 * D)) out.push("trial_day1_call");
  if (inTrial && trialStarted && f.connectedMarketplaces < 2 && within(now, c + 2 * D, c + 5 * D))
    out.push("trial_day2_nudge");
  if (f.status === "trialing" && within(now, c + 10 * D, c + 13 * D)) out.push("trial_day10_question");

  if (f.trialEndsAt) {
    const e = f.trialEndsAt.getTime();
    // "Choose a plan before your trial ends" is for the no-card trial only: a card-first trial rolls
    // into the plan chosen at the start, and one that never added a card never started.
    if (!f.cardFirst && !f.subscribed && within(now, e - 3 * D, e)) out.push("trial_ending");
    if (!f.cardFirst && !f.subscribed && within(now, e, e + 7 * D)) out.push("trial_ended");
    if (f.subscribed && f.status === "active" && within(now, e + 30 * D, e + 37 * D)) out.push("paid_day30_question");
  }

  if (f.subscribed && usage(f.plan, f.ordersThisMonth).kind === "over") out.push(`over_limit_${monthKey(now)}`);

  // One "payment failed" and one reminder 2 days before the grace ends, per unpaid spell (keyed on its start).
  if (f.status === "past_due" && f.pastDueSince) {
    const s = f.pastDueSince.getTime();
    const g = graceEndsAt(f.pastDueSince).getTime();
    const key = f.pastDueSince.toISOString().slice(0, 10);
    const failed: LifecycleKind = `payment_failed_${key}`;
    // A missed first email is sent late rather than alongside the reminder.
    if (!f.sent.has(failed)) {
      if (within(now, s, g)) out.push(failed);
    } else if (within(now, g - 2 * D, g)) out.push(`payment_reminder_${key}`);
  }

  return out.filter((k) => !f.sent.has(k));
}
