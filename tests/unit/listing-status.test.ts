import { describe, expect, it } from "vitest";
import { canEnd, listingBadge, marketplaceWaiting, stockStatus } from "@/domain/listings/status";

describe("how a product and its listings are described", () => {
  it("stock pill: low is 3 or fewer of a stocked item; a one-off with none left is sold", () => {
    expect(stockStatus(3, "stocked")).toEqual({ label: "Low stock", tone: "warn" });
    expect(stockStatus(1, "unique")).toEqual({ label: "In stock", tone: "ok" });
    expect(stockStatus(0, "unique")).toEqual({ label: "Sold", tone: "bad" });
    expect(stockStatus(0, "stocked")).toEqual({ label: "Out of stock", tone: "bad" });
  });

  it("badge: what the marketplace says comes first, then Mastore's own state", () => {
    expect(listingBadge({ managed: true, status: "active", review: { state: "processing" } }, "Amazon")).toEqual({
      label: "Waiting for Amazon",
      tone: "orange",
    });
    expect(
      listingBadge(
        { managed: true, status: "active", review: { state: "problem", action: { label: "x", url: "y" } } },
        "Amazon",
      ),
    ).toEqual({ label: "Needs approval", tone: "warn" });
    expect(listingBadge({ managed: false, status: "active" }, "eBay")).toEqual({
      label: "Not synced by Mastore",
      tone: "muted",
    });
    expect(listingBadge({ managed: true, status: "pending" }, "eBay")).toEqual({
      label: "Publishing…",
      tone: "neutral",
    });
  });

  it("End on is offered only for a synced listing that exists on the marketplace", () => {
    expect(canEnd({ managed: true, status: "active", external_listing_id: "123" })).toBe(true);
    expect(canEnd({ managed: true, status: "active", external_listing_id: "pending:abc" })).toBe(false);
    expect(canEnd({ managed: true, status: "error", external_listing_id: "123" })).toBe(true);
    expect(canEnd({ managed: false, status: "active", external_listing_id: "123" })).toBe(false);
  });

  it("waiting on a marketplace: normal for a while, then stuck with what its support needs", () => {
    const since = "2026-10-20T10:00:00Z";
    const normal = marketplaceWaiting("Amazon", since, "SKU A", Date.parse(since) + 3_600_000);
    expect(normal.stuck).toBe(false);
    expect(normal.text).toBe(
      "Amazon accepted this on 20 Oct, 11:00. A new Amazon listing can take an hour or two before buyers can buy it, and Amazon shows no progress meanwhile. Mastore checks every 2 minutes and this page updates by itself the moment buyers can buy it.",
    );
    const stuck = marketplaceWaiting("Amazon", since, "SKU A", Date.parse(since) + 4 * 3_600_000);
    expect(stuck).toEqual({
      stuck: true,
      text: "Amazon accepted this on 20 Oct, 11:00 but has not opened it to buyers, and has not said why. Ask Amazon's seller support with SKU A, accepted 20 Oct, 11:00.",
    });
  });
});
