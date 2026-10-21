import { describe, expect, it } from "vitest";
import {
  access,
  type BillingState,
  describe as describeState,
  fromStripeStatus,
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
