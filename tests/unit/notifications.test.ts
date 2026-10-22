import { describe, expect, it } from "vitest";
import { inQuietHours, notification, THROUGH_QUIET, ukHour } from "@/domain/notifications";

describe("phone notifications", () => {
  it("quiet hours run past midnight, and an equal start and end means none", () => {
    expect(inQuietHours(23, 22, 7)).toBe(true);
    expect(inQuietHours(3, 22, 7)).toBe(true);
    expect(inQuietHours(7, 22, 7)).toBe(false);
    expect(inQuietHours(12, 22, 7)).toBe(false);
    expect(inQuietHours(13, 12, 14)).toBe(true);
    expect(inQuietHours(5, 9, 9)).toBe(false);
  });

  it("reads the hour in UK time, summer and winter", () => {
    expect(ukHour(new Date("2026-07-01T21:30:00Z"))).toBe(22);
    expect(ukHour(new Date("2026-12-01T21:30:00Z"))).toBe(21);
  });

  it("only sold-twice and disconnected come through quiet hours", () => {
    expect([...THROUGH_QUIET].sort()).toEqual(["disconnected", "oversell"]);
  });

  it("says what happened and opens the right place", () => {
    expect(
      notification.sale({ marketplace: "eBay", quantity: 1, title: "Allah & Me", left: 14, productId: "p1" }),
    ).toEqual({
      kind: "sale",
      title: "eBay: 1 sold",
      body: "Allah & Me. 14 left.",
      url: "/product/p1",
    });
    expect(notification.disconnected({ marketplace: "Etsy" }).url).toBe("/marketplaces");
    expect(notification.returned({ marketplace: "eBay", title: "Mug" }).url).toBe("/returns");
    expect(
      notification.sale({ marketplace: "eBay", quantity: 2, title: "x".repeat(80), left: 0, productId: null }).body,
    ).toMatch(/^x{59}…\. 0 left\.$/);
  });
});
