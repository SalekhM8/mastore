import { describe, expect, it } from "vitest";
import { cleanSource } from "@/domain/attribution";
import { dueEmails, type LifecycleFacts, monthKey } from "@/domain/lifecycle";
import { renderClosure, renderLifecycle, renderMemberRemoved } from "@/emails/lifecycle";
import { readFeedback, signFeedback } from "@/lib/feedback-token";

const H = 3_600_000;
const D = 24 * H;
const created = new Date("2026-10-20T09:00:00Z");
const base: LifecycleFacts = {
  createdAt: created,
  trialEndsAt: new Date(created.getTime() + 14 * D),
  status: "trialing",
  subscribed: false,
  exempt: false,
  plan: "growth",
  connectedMarketplaces: 0,
  ordersThisMonth: 0,
  sent: new Set(),
};
const at = (ms: number) => new Date(created.getTime() + ms);

describe("which emails are due", () => {
  it("sends the setup-call email 2 hours in, and never to an old workspace", () => {
    expect(dueEmails(base, at(H))).toEqual([]);
    expect(dueEmails(base, at(2 * H))).toEqual(["trial_day1_call"]);
    expect(dueEmails(base, at(4 * D))).not.toContain("trial_day1_call");
  });

  it("nudges on day 2 only while fewer than 2 marketplaces are connected", () => {
    expect(dueEmails({ ...base, sent: new Set(["trial_day1_call"]) }, at(2 * D))).toEqual(["trial_day2_nudge"]);
    expect(dueEmails({ ...base, connectedMarketplaces: 2, sent: new Set(["trial_day1_call"]) }, at(2 * D))).toEqual([]);
  });

  it("asks the disappointment question on day 10, warns 3 days before the end, asks why after it", () => {
    expect(dueEmails(base, at(10 * D))).toContain("trial_day10_question");
    expect(dueEmails(base, at(11 * D + H))).toContain("trial_ending");
    expect(dueEmails({ ...base, subscribed: true }, at(11 * D + H))).not.toContain("trial_ending");
    expect(dueEmails(base, at(14 * D + H))).toContain("trial_ended");
    expect(dueEmails(base, at(22 * D))).not.toContain("trial_ended");
  });

  it("asks paying sellers again 30 days after the trial, and flags going over the plan once a month", () => {
    const paid = { ...base, subscribed: true, status: "active" as const, plan: "starter" as const };
    expect(dueEmails(paid, at(44 * D + H))).toContain("paid_day30_question");
    const over = dueEmails({ ...paid, ordersThisMonth: 151 }, new Date("2026-11-05T12:00:00Z"));
    expect(over).toContain("over_limit_2026-11");
    expect(
      dueEmails(
        { ...paid, ordersThisMonth: 151, sent: new Set(["over_limit_2026-11"]) },
        new Date("2026-11-05T12:00:00Z"),
      ),
    ).not.toContain("over_limit_2026-11");
  });

  it("card first: the setup-call offer goes out, but nothing about a trial that has not started", () => {
    const waiting = { ...base, cardFirst: true };
    expect(dueEmails(waiting, at(2 * H))).toEqual(["trial_day1_call"]);
    expect(dueEmails({ ...waiting, sent: new Set(["trial_day1_call"]) }, at(2 * D))).toEqual([]);
    expect(dueEmails(waiting, at(11 * D + H))).not.toContain("trial_ending");
    expect(dueEmails(waiting, at(14 * D + H))).not.toContain("trial_ended");
  });

  it("card first: a trial running on a card still gets the setup call and the connect nudge", () => {
    const started = { ...base, cardFirst: true, subscribed: true, trialEndsAt: new Date(created.getTime() + 7 * D) };
    expect(dueEmails(started, at(2 * H))).toEqual(["trial_day1_call"]);
    expect(dueEmails({ ...started, sent: new Set(["trial_day1_call"]) }, at(2 * D))).toEqual(["trial_day2_nudge"]);
    expect(dueEmails(started, at(5 * D))).not.toContain("trial_ending");
  });

  it("never emails billing-exempt workspaces and never repeats a sent email", () => {
    expect(dueEmails({ ...base, exempt: true }, at(2 * H))).toEqual([]);
    expect(dueEmails({ ...base, sent: new Set(["trial_day1_call"]) }, at(2 * H))).toEqual([]);
  });

  it("emails once when a payment fails and once 2 days before the grace ends, keyed on the unpaid spell", () => {
    const since = new Date("2026-11-03T10:00:00Z");
    const pd = {
      ...base,
      status: "past_due" as const,
      subscribed: true,
      plan: "starter" as const,
      pastDueSince: since,
    };
    const later = (ms: number) => new Date(since.getTime() + ms);
    expect(dueEmails(pd, later(H))).toContain("payment_failed_2026-11-03");
    const sent = new Set(["payment_failed_2026-11-03"]);
    expect(dueEmails({ ...pd, sent }, later(3 * D))).not.toContain("payment_reminder_2026-11-03");
    expect(dueEmails({ ...pd, sent }, later(5 * D + H))).toContain("payment_reminder_2026-11-03");
    // Never both at once: a missed first email goes alone.
    expect(dueEmails(pd, later(5 * D + H))).toEqual(["payment_failed_2026-11-03"]);
    expect(dueEmails({ ...pd, sent }, later(7 * D + H))).toEqual([]);
    expect(dueEmails({ ...pd, status: "active" }, later(H))).toEqual([]);
  });

  it("names the month in UK time", () => {
    expect(monthKey(new Date("2026-09-30T23:30:00Z"))).toBe("2026-10");
    expect(monthKey(new Date("2026-12-31T23:30:00Z"))).toBe("2026-12");
  });
});

describe("source tags", () => {
  it("keeps short safe tags and drops anything else", () => {
    expect(cleanSource("TT-Mastore")).toBe("tt-mastore");
    expect(cleanSource("ig-salekh")).toBe("ig-salekh");
    expect(cleanSource("a@b.com")).toBeNull();
    expect(cleanSource("<script>")).toBeNull();
    expect(cleanSource("x".repeat(40))).toBeNull();
    expect(cleanSource(undefined)).toBeNull();
  });
});

describe("one-click answer links", () => {
  const secret = "s".repeat(48);
  it("round-trip, reject tampering, and expire after 30 days", () => {
    const t = signFeedback(secret, { w: "ws-1", q: "exit", at: "trial_ended" }, 0);
    expect(readFeedback(secret, t, 1000)).toMatchObject({ w: "ws-1", q: "exit", at: "trial_ended" });
    expect(readFeedback(`${secret}x`, t, 1000)).toBeNull();
    expect(readFeedback(secret, `${t}x`, 1000)).toBeNull();
    expect(readFeedback(secret, t, 31 * D)).toBeNull();
  });
});

describe("email content", () => {
  const ctx = {
    appUrl: "https://mastorehq.com",
    workspaceName: "Bob's <Books>",
    plan: "starter" as const,
    connectedMarketplaces: 1,
    ordersThisMonth: 160,
    bookingUrl: null,
    answerUrl: (a: string) => `https://mastorehq.com/feedback?t=x&a=${a}`,
  };
  it("escapes the workspace name and gives every answer a link in text and HTML", () => {
    const m = renderLifecycle("trial_ended", ctx);
    expect(m.text).toContain("a=not_needed");
    expect(m.html).toContain("a=price");
    const over = renderLifecycle("over_limit_2026-11", ctx);
    expect(over.html).toContain("Bob&#39;s &lt;Books&gt;");
    expect(over.subject).toBe("You've gone over Starter's orders this month");
    expect(over.text).toContain("move to Growth");
  });
  it("says plainly what the trial-ended answer does", () => {
    expect(renderLifecycle("trial_ended", ctx).text).toContain("Your answer decides what I build next.");
    expect(renderLifecycle("trial_ended", ctx).text).not.toContain("genuinely");
  });
  it("gives the failure date and the deadline in the payment emails", () => {
    const c = { ...ctx, pastDueSince: new Date("2026-11-03T10:00:00Z") };
    const first = renderLifecycle("payment_failed_2026-11-03", c);
    expect(first.subject).toBe("A payment for Mastore failed");
    expect(first.text).toContain("on Tuesday 3 November");
    expect(first.text).toContain("by Tuesday 10 November");
    expect(renderLifecycle("payment_reminder_2026-11-03", c).subject).toBe("2 days left to update your card");
  });
  it("tells a removed member why, and the owner when the workspace will close", () => {
    expect(renderMemberRemoved({ workspaceName: "Bob's", planName: "Growth" }).text).toContain(
      "moved to the Growth plan",
    );
    const req = renderClosure("requested", {
      appUrl: "https://mastorehq.com",
      workspaceName: "Bob's",
      closesOn: new Date("2026-11-20T12:00:00Z"),
    });
    expect(req.subject).toBe("Bob's will close on Friday 20 November");
    expect(req.text).toContain("https://mastorehq.com/app/account");
  });
  it("asks for a reply when there is no booking page", () => {
    expect(renderLifecycle("trial_day1_call", ctx).text).toContain("reply to this email");
    expect(renderLifecycle("trial_day1_call", { ...ctx, bookingUrl: "https://cal.com/x" }).text).toContain(
      "https://cal.com/x",
    );
  });
});
