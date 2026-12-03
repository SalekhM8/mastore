import { describe, expect, it } from "vitest";
import {
  access,
  accessFor,
  type BillingState,
  CARD_FIRST_TRIAL_DAYS,
  cardFirstPending,
  changeTerms,
  currentPlan,
  describe as describeState,
  fromStripeStatus,
  graceEndsAt,
  PAST_DUE_GRACE_DAYS,
  syncStopStep,
  syncStopsAt,
} from "@/domain/billing";

const NOW = new Date("2026-10-01T12:00:00.000Z");
const day = 86_400_000;
const base: BillingState = {
  status: "trialing",
  subscriptionId: null,
  trialEndsAt: new Date(NOW.getTime() + 10 * day).toISOString(),
  exempt: false,
  plan: "growth",
  interval: null,
};

describe("billing access", () => {
  it("a fresh trial without a card can use the app and is asked for a card", () => {
    expect(access(base, NOW)).toEqual({ kind: "needs_card", trialEndsAt: base.trialEndsAt });
  });
  it("an expired trial without a card is locked", () => {
    const s = { ...base, trialEndsAt: new Date(NOW.getTime() - day).toISOString() };
    expect(access(s, NOW)).toEqual({ kind: "locked", reason: "trial_over" });
  });
  it("a trial with a card on file and an active subscription are both fine", () => {
    expect(access({ ...base, subscriptionId: "sub_1" }, NOW)).toEqual({ kind: "ok" });
    expect(access({ ...base, subscriptionId: "sub_1", status: "active" }, NOW)).toEqual({ kind: "ok" });
  });
  it("past due keeps access for the grace window, then locks", () => {
    const s: BillingState = { ...base, subscriptionId: "sub_1", status: "past_due" };
    expect(access(s, NOW, new Date(NOW.getTime() - (PAST_DUE_GRACE_DAYS - 1) * day))).toEqual({ kind: "ok" });
    expect(access(s, NOW, new Date(NOW.getTime() - PAST_DUE_GRACE_DAYS * day))).toEqual({
      kind: "locked",
      reason: "past_due",
    });
    expect(access(s, NOW)).toEqual({ kind: "ok" });
  });
  it("cancelled and paused lock; exempt never locks", () => {
    expect(access({ ...base, subscriptionId: "sub_1", status: "cancelled" }, NOW)).toEqual({
      kind: "locked",
      reason: "cancelled",
    });
    expect(access({ ...base, subscriptionId: "sub_1", status: "paused" }, NOW)).toEqual({
      kind: "locked",
      reason: "paused",
    });
    expect(access({ ...base, status: "cancelled", exempt: true }, NOW)).toEqual({ kind: "ok" });
  });
  it("a card-first workspace with no card is locked until it adds one; older trials are not", () => {
    const first = { card_first: true };
    expect(accessFor(base, NOW, first)).toEqual({ kind: "locked", reason: "card_first" });
    expect(cardFirstPending(base, first)).toBe(true);
    // A workspace from before card first keeps its no-card trial.
    expect(accessFor(base, NOW, {})).toEqual({ kind: "needs_card", trialEndsAt: base.trialEndsAt });
    expect(accessFor(base, NOW, null)).toEqual({ kind: "needs_card", trialEndsAt: base.trialEndsAt });
  });
  it("a card-first workspace is in once Stripe has its trial subscription", () => {
    const first = { card_first: true };
    const started = { ...base, subscriptionId: "sub_1" };
    expect(cardFirstPending(started, first)).toBe(false);
    expect(accessFor(started, NOW, first)).toEqual({ kind: "ok" });
  });
  it("card first never blocks an exempt workspace, and an ended subscription is the ordinary lock", () => {
    const first = { card_first: true };
    expect(accessFor({ ...base, exempt: true }, NOW, first)).toEqual({ kind: "ok" });
    expect(accessFor({ ...base, status: "cancelled" }, NOW, first)).toEqual({ kind: "locked", reason: "trial_over" });
    // Only a real true counts.
    expect(accessFor(base, NOW, { card_first: "yes" }).kind).toBe("needs_card");
  });
  it("the card-first trial is 7 days", () => {
    expect(CARD_FIRST_TRIAL_DAYS).toBe(7);
  });
  it("maps Stripe statuses conservatively", () => {
    expect(fromStripeStatus("trialing")).toBe("trialing");
    expect(fromStripeStatus("active")).toBe("active");
    for (const s of ["past_due", "unpaid", "incomplete"]) expect(fromStripeStatus(s)).toBe("past_due");
    expect(fromStripeStatus("paused")).toBe("paused");
    for (const s of ["canceled", "incomplete_expired", "something_new"]) expect(fromStripeStatus(s)).toBe("cancelled");
  });
  it("describes the state in plain words", () => {
    expect(describeState(base, NOW)).toContain("10 days left");
    expect(
      describeState({ ...base, subscriptionId: "sub_1", status: "active", plan: "starter", interval: "month" }, NOW),
    ).toBe("Starter, £25 a month.");
    expect(
      describeState({ ...base, subscriptionId: "sub_1", status: "active", plan: "pro", interval: "year" }, NOW),
    ).toBe("Pro, £990 a year.");
    expect(describeState({ ...base, exempt: true }, NOW)).toContain("Founding");
  });
});

describe("ended trial wording", () => {
  it("says the trial has ended instead of 0 days left", () => {
    const now = new Date("2026-10-20T12:00:00Z");
    expect(
      describeState(
        {
          status: "trialing",
          subscriptionId: null,
          trialEndsAt: "2026-10-19T12:00:00Z",
          exempt: false,
          plan: "growth",
          interval: null,
        },
        now,
      ),
    ).toBe("Your trial has ended. Choose a plan to keep using Mastore.");
  });
});

describe("sync stop", () => {
  const t = (d: number) => new Date(NOW.getTime() + d * day);
  it("starts the countdown when the app locks, stops 7 days on, and resumes once paid", () => {
    expect(syncStopStep({ locked: false, lockedSince: null, stopped: false, now: NOW })).toBe("none");
    expect(syncStopStep({ locked: true, lockedSince: null, stopped: false, now: NOW })).toBe("warn");
    expect(syncStopStep({ locked: true, lockedSince: NOW, stopped: false, now: t(6.9) })).toBe("none");
    expect(syncStopStep({ locked: true, lockedSince: NOW, stopped: false, now: t(7) })).toBe("stop");
    expect(syncStopStep({ locked: true, lockedSince: NOW, stopped: true, now: t(30) })).toBe("none");
    expect(syncStopStep({ locked: false, lockedSince: NOW, stopped: true, now: t(30) })).toBe("resume");
    expect(syncStopStep({ locked: false, lockedSince: NOW, stopped: false, now: t(2) })).toBe("resume");
    expect(syncStopsAt(NOW)).toEqual(t(7));
  });
});

describe("trial features until the trial ends", () => {
  const sub: BillingState = { ...base, subscriptionId: "sub_1", plan: "starter", interval: "month" };
  it("a Starter subscription chosen during the trial keeps Growth until the trial's end", () => {
    expect(currentPlan(sub, NOW)).toBe("growth");
    expect(currentPlan(sub, new Date(NOW.getTime() + 10 * day))).toBe("starter");
  });
  it("once Stripe says active, the chosen plan applies even if the old trial date is ahead", () => {
    expect(currentPlan({ ...sub, status: "active" }, NOW)).toBe("starter");
  });
  it("a bigger plan chosen during the trial applies at once; exempt is always Pro", () => {
    expect(currentPlan({ ...sub, plan: "pro" }, NOW)).toBe("pro");
    expect(currentPlan({ ...sub, exempt: true }, NOW)).toBe("pro");
    expect(currentPlan({ ...base, plan: "starter" }, NOW)).toBe("growth");
  });
});

describe("past due grace", () => {
  it("ends PAST_DUE_GRACE_DAYS after the first failure", () => {
    expect(graceEndsAt(NOW)).toEqual(new Date(NOW.getTime() + PAST_DUE_GRACE_DAYS * day));
  });
});

describe("plan change wording matches what is billed", () => {
  const t = (from: [string, string], to: [string, string], trialing = false) =>
    changeTerms({
      from: { plan: from[0] as "starter", interval: from[1] as "month" },
      to: { plan: to[0] as "starter", interval: to[1] as "month" },
      trialing,
      trialEndsAt: "2026-11-02T12:00:00Z",
    });
  it("monthly to yearly on the same plan is charged now and says so", () => {
    const r = t(["growth", "month"], ["growth", "year"]);
    expect(r.chargeNow).toBe(true);
    expect(r.text).toContain("You are charged £490 now");
  });
  it("a tier rise on the same interval charges the difference; a drop credits the next invoice", () => {
    expect(t(["starter", "month"], ["growth", "month"])).toEqual({
      chargeNow: true,
      text: "You are charged the difference for the rest of this billing period today.",
    });
    const down = t(["pro", "month"], ["growth", "month"]);
    expect(down.chargeNow).toBe(false);
    expect(down.text).toContain("comes off your next invoice");
  });
  it("yearly to monthly moves the billing date and says what is charged", () => {
    const r = t(["growth", "year"], ["growth", "month"]);
    expect(r.chargeNow).toBe(false);
    expect(r.text).toContain("Your billing date moves to today. You are charged £49 now");
  });
  it("nothing is charged during a trial", () => {
    const r = t(["growth", "month"], ["growth", "year"], true);
    expect(r.text).toContain("nothing is charged now");
    expect(r.text).toContain("Monday 2 November");
  });
});

describe("access while closing", () => {
  const over: BillingState = {
    ...base,
    status: "trialing",
    subscriptionId: null,
    trialEndsAt: new Date(NOW.getTime() - day).toISOString(),
  };
  it("a workspace waiting to close keeps working until its closure date, then locks as normal", () => {
    expect(accessFor(over, NOW, {}).kind).toBe("locked");
    const asked = new Date(NOW.getTime() - 10 * day).toISOString();
    expect(accessFor(over, NOW, { closure_requested_at: asked }).kind).toBe("ok");
    const long = new Date(NOW.getTime() - 31 * day).toISOString();
    expect(accessFor(over, NOW, { closure_requested_at: long }).kind).toBe("locked");
  });
  it("reads the failed-payment date from settings", () => {
    const due: BillingState = { ...base, status: "past_due", subscriptionId: "sub_1" };
    const failed = new Date(NOW.getTime() - 8 * day).toISOString();
    expect(accessFor(due, NOW, { billing_past_due_since: failed })).toEqual({ kind: "locked", reason: "past_due" });
  });
});
