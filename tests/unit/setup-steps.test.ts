import { describe, expect, it } from "vitest";
import {
  ADD_MARKETPLACE_HREF,
  plannedSteps,
  REVIEW_HREF,
  type SetupAccount,
  SYNC_HREF,
  secondsLeft,
  setupMinutes,
  setupSeconds,
  setupSteps,
} from "@/domain/setup-steps";

const live = [
  { channel: "ebay", name: "eBay", href: "/connect/ebay/start" },
  { channel: "amazon", name: "Amazon", href: "/connect/amazon/start" },
  { channel: "etsy", name: "Etsy", href: "/connect/etsy/start" },
];

const acct = (channel: string, over: Partial<SetupAccount> = {}): SetupAccount => ({
  channel,
  status: "healthy",
  syncEnabled: false,
  importing: false,
  ...over,
});

describe("the fully-synced steps", () => {
  it("connects each live marketplace ticked, in order, then the check and the switch", () => {
    const steps = setupSteps({
      sellsOn: ["ebay", "etsy", "tiktok", "vinted", "website", "none"],
      connectable: live,
      accounts: [],
      waitingReview: 0,
    });
    expect(steps.map((s) => s.title)).toEqual([
      "Connect eBay",
      "Connect Etsy",
      "Check your imported listings",
      "Turn on sync",
    ]);
    expect(steps.map((s) => s.href)).toEqual(["/connect/ebay/start", "/connect/etsy/start", REVIEW_HREF, SYNC_HREF]);
    expect(steps.every((s) => !s.done)).toBe(true);
    expect(setupMinutes(steps)).toBe(6);
    expect(setupSeconds(steps)).toBe(375);
  });

  it("asks for any marketplace when none ticked can be connected yet", () => {
    const steps = setupSteps({ sellsOn: ["depop"], connectable: live, accounts: [], waitingReview: 0 });
    expect(steps[0]).toMatchObject({
      kind: "connect-any",
      title: "Connect your first marketplace",
      body: "eBay, Amazon or Etsy.",
      href: ADD_MARKETPLACE_HREF,
      done: false,
    });
    expect(steps).toHaveLength(3);
  });

  it("offers the own-website slot only where it can be connected", () => {
    const withWix = [...live, { channel: "storefront", name: "Wix", href: "/connect/storefront/start" }];
    const steps = setupSteps({ sellsOn: ["website"], connectable: withWix, accounts: [], waitingReview: 0 });
    expect(steps[0]?.title).toBe("Connect Wix");
  });

  it("ticks a connect step only once that marketplace is really connected", () => {
    const steps = setupSteps({
      sellsOn: ["ebay", "etsy"],
      connectable: live,
      accounts: [acct("ebay"), acct("etsy", { status: "auth_revoked" })],
      waitingReview: 3,
    });
    expect(steps.map((s) => s.done)).toEqual([true, false, false, false]);
  });

  it("ticks the check when nothing waits and no import is running", () => {
    const base = { sellsOn: ["ebay"], connectable: live, waitingReview: 0 };
    expect(setupSteps({ ...base, accounts: [acct("ebay", { importing: true })] })[1]?.done).toBe(false);
    expect(setupSteps({ ...base, accounts: [acct("ebay")], waitingReview: 2 })[1]?.done).toBe(false);
    expect(setupSteps({ ...base, accounts: [acct("ebay")] })[1]?.done).toBe(true);
  });

  it("ticks sync only when every connected shop has it on", () => {
    const base = { sellsOn: ["ebay", "amazon"], connectable: live, waitingReview: 0 };
    const half = setupSteps({ ...base, accounts: [acct("ebay", { syncEnabled: true }), acct("amazon")] });
    expect(half.at(-1)?.done).toBe(false);
    const all = setupSteps({
      ...base,
      accounts: [acct("ebay", { syncEnabled: true }), acct("amazon", { syncEnabled: true })],
    });
    expect(all.every((s) => s.done)).toBe(true);
  });

  it("plans the welcome's minutes before any shop exists", () => {
    expect(setupMinutes(plannedSteps(["ebay", "etsy", "amazon"], live))).toBe(8);
    expect(setupMinutes(plannedSteps(["none"], live))).toBe(4);
  });

  it("counts down from the start, never below zero", () => {
    expect(secondsLeft(375, 0)).toBe(375);
    expect(secondsLeft(375, 75_900)).toBe(300);
    expect(secondsLeft(375, 10 * 60_000)).toBe(0);
    expect(secondsLeft(375, -5000)).toBe(375);
  });
});
