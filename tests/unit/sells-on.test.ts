import { describe, expect, it } from "vitest";
import { sellsOn, sellsOnLabels } from "@/domain/sells-on";

describe("where a new seller sells", () => {
  it("keeps known answers once each, in the listed order, and drops anything else", () => {
    expect(sellsOn(["etsy", "ebay", "etsy", "depop", 3])).toEqual(["ebay", "etsy"]);
    expect(sellsOn([])).toEqual([]);
  });
  it("names them for the founder", () => {
    expect(sellsOnLabels(["ebay", "tiktok", "none"])).toBe("eBay, TikTok Shop, Not selling yet");
  });
});
