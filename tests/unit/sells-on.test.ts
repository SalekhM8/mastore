import { describe, expect, it } from "vitest";
import { sellsOn, sellsOnLabels } from "@/domain/sells-on";

describe("where a new seller sells", () => {
  it("keeps known answers once each, in the listed order, and drops anything else", () => {
    expect(sellsOn(["vinted", "etsy", "ebay", "etsy", "myspace", 3])).toEqual(["ebay", "etsy", "vinted"]);
    expect(sellsOn([])).toEqual([]);
  });
  it("names them for the founder", () => {
    expect(sellsOnLabels(["ebay", "tiktok", "depop", "none"])).toBe("eBay, TikTok Shop, Depop, Not selling yet");
  });
});
