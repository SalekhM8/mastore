import { describe, expect, it } from "vitest";
import { currentPlan } from "@/domain/billing";
import {
  downgradeLosses,
  effectivePlan,
  fromLookupKey,
  hasFeature,
  lookupKey,
  monthStartUk,
  planFor,
  planForOrders,
  seatCuts,
  usage,
} from "@/domain/plans";

describe("plans", () => {
  it("round-trips Stripe lookup keys and ignores anything else", () => {
    expect(fromLookupKey(lookupKey("growth", "year"))).toEqual({ plan: "growth", interval: "year" });
    expect(fromLookupKey("mastore_starter_monthly")).toEqual({ plan: "starter", interval: "month" });
    expect(fromLookupKey("mastore_hq_monthly_50")).toBeNull();
    expect(fromLookupKey(null)).toBeNull();
  });

  it("gives a trial Growth, an exempt workspace Pro, and a subscriber their plan", () => {
    expect(effectivePlan({ plan: "starter", subscribed: false, exempt: false })).toBe("growth");
    expect(effectivePlan({ plan: "starter", subscribed: true, exempt: false })).toBe("starter");
    expect(effectivePlan({ plan: "starter", subscribed: true, exempt: true })).toBe("pro");
    expect(
      currentPlan({
        status: "trialing",
        subscriptionId: null,
        trialEndsAt: null,
        exempt: false,
        plan: "starter",
        interval: null,
      }),
    ).toBe("growth");
  });

  it("unlocks features by plan, and names the cheapest plan that has one", () => {
    expect(hasFeature("starter", "dashboard")).toBe(true);
    expect(hasFeature("starter", "assistants")).toBe(false);
    expect(hasFeature("growth", "assistants")).toBe(true);
    expect(hasFeature("growth", "team")).toBe(false);
    expect(planFor("dashboard").id).toBe("starter");
    expect(planFor("assistants").id).toBe("growth");
    expect(planFor("team").id).toBe("pro");
  });

  it("warns at 80% of the order limit and asks for the next plan when over, never for Pro", () => {
    expect(usage("starter", 10)).toEqual({ kind: "ok", used: 10, limit: 150 });
    expect(usage("starter", 120).kind).toBe("near");
    const over = usage("starter", 151);
    expect(over.kind).toBe("over");
    expect(over.kind === "over" && over.next?.id).toBe("growth");
    expect(usage("growth", 1001).kind === "over" && usage("growth", 1001)).toMatchObject({ next: { id: "pro" } });
    expect(usage("pro", 50_000)).toEqual({ kind: "ok", used: 50_000, limit: null });
    expect(planForOrders(150)).toBe("starter");
    expect(planForOrders(151)).toBe("growth");
    expect(planForOrders(5000)).toBe("pro");
  });

  it("says what a downgrade takes away, and nothing for an upgrade", () => {
    expect(downgradeLosses("starter", "pro", 1)).toEqual([]);
    // Starter keeps the Sales page: only the assistants go.
    expect(downgradeLosses("growth", "starter", 1)).toEqual([
      "Claude and ChatGPT: connected assistants are signed out",
    ]);
    expect(downgradeLosses("pro", "growth", 4)).toEqual(["Team logins: 3 members lose access"]);
  });

  it("names who is removed and which invites go, and says when the month is already over the new limit", () => {
    expect(
      downgradeLosses("pro", "growth", 3, { removed: ["c@x.uk", "b@x.uk"], invitesCancelled: ["d@x.uk"] }),
    ).toEqual(["Team logins: c@x.uk, b@x.uk lose access", "Open invite to d@x.uk cancelled"]);
    expect(downgradeLosses("pro", "growth", 2, { removed: ["b@x.uk"] })).toEqual(["Team logins: b@x.uk loses access"]);
    expect(downgradeLosses("growth", "starter", 1, { ordersThisMonth: 151 })).toContain(
      "Orders: 151 this month already, over Starter's 150. Sync carries on, and you will be asked to move up",
    );
    expect(downgradeLosses("growth", "starter", 1, { ordersThisMonth: 150 }).some((l) => l.startsWith("Orders"))).toBe(
      false,
    );
  });

  it("cuts members newest first, then invites beyond what is left, never the owner", () => {
    // Pro to Growth: 1 seat, held by the owner.
    expect(seatCuts({ seats: 1, owners: 1, members: ["new", "old"], invites: ["i2", "i1"] })).toEqual({
      removed: ["new", "old"],
      invitesCancelled: ["i2", "i1"],
    });
    // 5 seats, owner + 2 members: 2 invites fit, the newest of 3 goes.
    expect(seatCuts({ seats: 5, owners: 1, members: ["b", "a"], invites: ["i3", "i2", "i1"] })).toEqual({
      removed: [],
      invitesCancelled: ["i3"],
    });
    expect(seatCuts({ seats: 5, owners: 1, members: [], invites: [] })).toEqual({ removed: [], invitesCancelled: [] });
    // 2 seats (owner + 1): the newest of 3 members stay out, the oldest keeps their login.
    expect(seatCuts({ seats: 2, owners: 1, members: ["c", "b", "a"], invites: ["i1"] })).toEqual({
      removed: ["c", "b"],
      invitesCancelled: ["i1"],
    });
  });

  it("starts the month at midnight UK time in winter and in summer", () => {
    expect(monthStartUk(new Date("2026-12-15T10:00:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(monthStartUk(new Date("2026-07-15T10:00:00Z")).toISOString()).toBe("2026-06-30T23:00:00.000Z");
    // 00:30 BST on 1 Oct is still 30 Sep in UTC but already October in the UK.
    expect(monthStartUk(new Date("2026-09-30T23:30:00Z")).toISOString()).toBe("2026-09-30T23:00:00.000Z");
  });
});
