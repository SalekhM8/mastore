import { describe, expect, it } from "vitest";
import { plainMarketplaceMessage } from "@/domain/channels/messages";
import { describeError, putRightLater } from "@/domain/ops/updates";

describe("marketplace refusals in plain English", () => {
  it("names the TikTok detail that is missing, as TikTok worded it on 29 Oct 2026", () => {
    const raw =
      "Invalid Parameter. Parameter `Neckline` is invalid because the request is missing product attribute ID `100393`. Provide this product attribute and retry.";
    expect(plainMarketplaceMessage(raw)).toBe(
      'TikTok Shop needs "Neckline" filled in for this category. Add it for TikTok Shop on the product, then publish again.',
    );
    expect(describeError({ message: raw })).toContain('"Neckline"');
    expect(plainMarketplaceMessage("The parcel length is required")).toBe("The parcel length is required");
  });
});

describe("a stopped update put right later", () => {
  const job = { status: "dead", kind: "listing_create", channel_listing_id: "l1", created_at: "2026-10-29T15:07:00Z" };
  it("is settled when the listing went live, or the same change was later accepted", () => {
    expect(putRightLater(job, [], "active")).toBe(true);
    expect(putRightLater(job, [], "error")).toBe(false);
    const stock = { ...job, kind: "stock" };
    const later = { status: "succeeded", kind: "stock", channel_listing_id: "l1", created_at: "2026-10-29T15:08:00Z" };
    expect(putRightLater(stock, [later], null)).toBe(true);
    expect(putRightLater(stock, [{ ...later, channel_listing_id: "l2" }], null)).toBe(false);
    expect(putRightLater({ ...stock, status: "succeeded" }, [later], null)).toBe(false);
  });
});
