import { describe, expect, it } from "vitest";
import { bufferFor, onHandFromShown, shownQuantity } from "@/domain/ledger/buffer";

describe("hold back", () => {
  it("Amazon holds back 1 by default, other shops none, and the seller's own setting wins", () => {
    expect(bufferFor("amazon", {})).toBe(1);
    expect(bufferFor("etsy", undefined)).toBe(0);
    expect(bufferFor("amazon", { stock_buffer: "0" })).toBe(0);
    expect(bufferFor("ebay", { stock_buffer: 2 })).toBe(2);
    expect(bufferFor("amazon", { stock_buffer: "-1" })).toBe(1);
  });
  it("the last unit is kept off the slow shop, never below 0", () => {
    expect(shownQuantity(15, 1, "stocked")).toBe(14);
    expect(shownQuantity(1, 1, "stocked")).toBe(0);
    expect(shownQuantity(0, 1, "stocked")).toBe(0);
  });
  it("a one-off item is never held back", () => {
    expect(shownQuantity(1, 1, "unique")).toBe(1);
  });
  it("a number the seller types on that shop maps back to the real count", () => {
    expect(onHandFromShown(5, 1, "stocked")).toBe(6);
    expect(onHandFromShown(0, 1, "stocked")).toBe(0);
    expect(onHandFromShown(1, 1, "unique")).toBe(1);
  });
});
