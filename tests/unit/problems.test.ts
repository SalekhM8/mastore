import { describe, expect, it } from "vitest";
import { theOwner } from "@/contract/app-v1";
import { describeProblem, type ProblemInput, reconnectHref } from "@/domain/ops/problems";
import { renderAlert, renderWeekly } from "@/emails/lifecycle";
import { nextHealthCheckAt } from "@/jobs/health";
import { troubleFor } from "@/lib/channel-status";

const base: ProblemInput = {
  kind: "auth_revoked",
  details: {},
  marketplace: "eBay",
  reconnectHref: "/connect/ebay/start",
  productId: null,
  productTitle: null,
  listingTitle: null,
  orderId: null,
  isOwner: true,
};

describe("problems in plain English", () => {
  it("a disconnected shop offers the owner Reconnect, and tells a member to ask the owner", () => {
    const owner = describeProblem(base);
    expect(owner.title).toBe("eBay needs reconnecting");
    expect(owner.action).toEqual({ label: "Reconnect eBay", href: "/connect/ebay/start" });
    expect(owner.dismissible).toBe(false);
    const member = describeProblem({ ...base, isOwner: false });
    expect(member.action).toBeNull();
    expect(member.note).toContain("Ask the workspace owner");
  });

  it("a disconnected shop the seller no longer uses can be disconnected instead, owner only", () => {
    const owner = describeProblem({ ...base, accountId: "acc-1" });
    expect(owner.alternative).toEqual({ label: "Disconnect eBay", href: "/app/channels/acc-1/disconnect" });
    expect(owner.body).toContain("No longer sell on eBay? Disconnect it instead");
    const member = describeProblem({ ...base, accountId: "acc-1", isOwner: false });
    expect(member.alternative).toBeNull();
    expect(member.note).toContain("disconnect it if you no longer sell there");
    expect(describeProblem({ ...base, kind: "oversell", accountId: "acc-1" }).alternative).toBeNull();
  });

  it("tells a member who the owner is when known", () => {
    const named = describeProblem({ ...base, isOwner: false, owner: theOwner("sam@shop.co.uk") });
    expect(named.note).toBe(
      "Ask the workspace owner, sam@shop.co.uk, to reconnect it, or to disconnect it if you no longer sell there.",
    );
    expect(theOwner(null)).toBe("the workspace owner");
  });

  it("puts a connected marketplace failing a check where the seller looks, but not one that lost its sign-in", () => {
    const failed = {
      checked_at: "2026-10-23T09:00:00Z",
      ok: false,
      failed: [{ check: "orders" as const, label: "read your orders", message: "eBay is down." }],
    };
    expect(
      troubleFor([
        { id: "a", channelName: "eBay", status: "degraded", health: failed },
        { id: "b", channelName: "Etsy", status: "auth_revoked", health: failed },
        { id: "c", channelName: "Amazon", status: "healthy", health: { ...failed, ok: true, failed: [] } },
        { id: "d", channelName: "TikTok Shop", status: "healthy", health: undefined },
      ]),
    ).toEqual([{ accountId: "a", channelName: "eBay", lines: ["Can't read your orders: eBay is down."] }]);
  });

  it("an unmatched sale names the listing, says what to do with stock, and links the import check", () => {
    const v = describeProblem({
      ...base,
      kind: "unmatched_sale",
      details: { external_order_id: "123-4", external_listing_id: "998", listing_title: "Blue mug", count: 3 },
    });
    expect(v.body).toContain('Order 123-4 sold "Blue mug"');
    expect(v.body).toContain("lower its stock there by hand");
    expect(v.body).not.toMatch(/SKU/);
    expect(v.action?.href).toBe("/app/catalogue/review");
    expect(v.repeats).toBe(3);
  });

  it("a stopped update quotes the marketplace and links the product", () => {
    const v = describeProblem({
      ...base,
      kind: "push_dead",
      productId: "p1",
      productTitle: "Blue mug",
      details: { error: { message: "Category is invalid." } },
    });
    expect(v.title).toBe("An update to Blue mug on eBay stopped");
    expect(v.body).toContain('eBay said: "Category is invalid."');
    expect(v.action?.href).toBe("/app/catalogue/p1");
  });

  it("an oversell names the order", () => {
    const v = describeProblem({ ...base, kind: "oversell", productTitle: "Blue mug", orderId: "O-9" });
    expect(v.title).toBe("Blue mug sold after it had sold out");
    expect(v.body).toContain("Order O-9 on eBay");
  });

  it("no copy uses old brand names, raw codes or exclamation marks", () => {
    for (const kind of [
      "auth_revoked",
      "push_dead",
      "drift",
      "unmatched_sale",
      "oversell",
      "webhook_signature_failed",
    ]) {
      const v = describeProblem({ ...base, kind, details: { drifted: 4, checked: 10 } });
      const text = `${v.title} ${v.body}`;
      expect(text).not.toMatch(/Sync\b|_|!|—/);
    }
  });

  it("OnBuy reconnects on its own page", () => {
    expect(reconnectHref("onbuy")).toBe("/connect/onbuy");
    expect(reconnectHref("etsy")).toBe("/connect/etsy/start");
  });
});

describe("next scheduled shop check", () => {
  it("is minute 41 of the next third hour, UTC", () => {
    expect(nextHealthCheckAt(new Date("2026-10-21T10:00:00Z")).toISOString()).toBe("2026-10-21T12:41:00.000Z");
    expect(nextHealthCheckAt(new Date("2026-10-21T12:30:00Z")).toISOString()).toBe("2026-10-21T12:41:00.000Z");
    expect(nextHealthCheckAt(new Date("2026-10-21T12:41:00Z")).toISOString()).toBe("2026-10-21T15:41:00.000Z");
    expect(nextHealthCheckAt(new Date("2026-10-21T22:50:00Z")).toISOString()).toBe("2026-10-22T00:41:00.000Z");
  });
});

describe("weekly email", () => {
  const week = {
    appUrl: "https://app.test",
    workspaceName: "Bob's Books",
    weekLabel: "week of 12 Oct to 18 Oct",
    revenueMinor: 12_000,
    orders: 4,
    units: 5,
    bestMarketplace: "eBay",
    topSeller: "Blue mug",
    lastUnitsSold: 2,
    lowStock: [],
    previousRevenueMinor: 10_000,
  };

  it("shows a rise with a plus sign", () => {
    expect(renderWeekly(week).text).toContain("(+20% on the week before)");
    expect(renderWeekly({ ...week, previousRevenueMinor: 15_000 }).text).toContain("(-20% on the week before)");
  });

  it("puts what needs the seller first, and is sent even with no sales", () => {
    const m = renderWeekly({
      ...week,
      orders: 0,
      revenueMinor: 0,
      disconnected: ["Etsy"],
      openProblems: 3,
      returnsWaiting: 2,
      oversells: 1,
    });
    expect(m.subject).toBe("Your week: 4 things need you");
    expect(m.text).toContain("Etsy needs reconnecting");
    expect(m.text).toContain("2 returns waiting");
    expect(m.text).toContain("1 item sold after selling out");
    expect(m.text).toContain("1 other problem");
    expect(m.text).toContain("No sales last week.");
  });
});

describe("alert emails", () => {
  it("a disconnect links to Marketplaces", () => {
    const m = renderAlert({
      kind: "disconnected",
      appUrl: "https://app.test/",
      workspaceName: "Bob's Books",
      marketplace: "eBay",
      reconnectPath: "/app/channels",
    });
    expect(m.subject).toBe("eBay needs reconnecting to Mastore");
    expect(m.text).toContain("https://app.test/app/channels");
  });

  it("an oversell names the item and the order", () => {
    const m = renderAlert({
      kind: "oversell",
      appUrl: "https://app.test",
      workspaceName: "Bob's Books",
      marketplace: "Amazon",
      productTitle: "Blue mug",
      orderId: "202-1",
    });
    expect(m.subject).toBe("Sold when out of stock: Blue mug on Amazon");
    expect(m.text).toContain("(order 202-1)");
  });
});
