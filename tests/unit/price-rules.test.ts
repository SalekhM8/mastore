import { describe, expect, it } from "vitest";
import { describeRule, priceFor, ruleFrom } from "@/domain/pricing/rules";

describe("per-shop price rules", () => {
  it("adds a percentage or a fixed amount, and can end prices in .99", () => {
    expect(priceFor(1000, { type: "percent", value: 15, round: "none" })).toBe(1150);
    expect(priceFor(1000, { type: "fixed", value: 150, round: "none" })).toBe(1150);
    expect(priceFor(1231, { type: "none", value: 0, round: "99" })).toBe(1299);
    expect(priceFor(1000, { type: "percent", value: 15, round: "99" })).toBe(1199);
    expect(priceFor(100, { type: "fixed", value: -500, round: "none" })).toBe(1);
  });
  it("reads saved shop settings and describes them", () => {
    const r = ruleFrom({ price_adjust_type: "percent", price_adjust_value: "15", price_round: "99" });
    expect(r).toEqual({ type: "percent", value: 15, round: "99" });
    expect(describeRule(r)).toBe("+15%, ending in .99");
    expect(describeRule(ruleFrom({}))).toBe("Same as your product price");
  });
});
