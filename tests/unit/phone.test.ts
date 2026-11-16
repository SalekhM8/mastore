import { describe, expect, it } from "vitest";
import { contactPhone } from "@/domain/phone";

describe("contactPhone", () => {
  it("reads a UK number however it is typed", () => {
    for (const typed of [
      "07700 900123",
      "07700-900-123",
      "+44 7700 900123",
      "+44 (0)7700 900123",
      "447700900123",
      "0044 7700 900123",
    ]) {
      expect(contactPhone(typed)).toBe("+447700900123");
    }
    expect(contactPhone("0121 496 0123")).toBe("+441214960123");
  });

  it("takes a number from elsewhere when it has its country code", () => {
    expect(contactPhone("+1 (415) 555-0132")).toBe("+14155550132");
    expect(contactPhone("+353 85 123 4567")).toBe("+353851234567");
  });

  it("refuses what could not be dialled", () => {
    for (const typed of [
      "",
      "abc",
      "12345",
      "07700",
      "0770090012345678",
      "7700900123",
      "call me",
      "+",
      "07700 900123 ext 4",
    ]) {
      expect(contactPhone(typed)).toBeNull();
    }
    expect(contactPhone(undefined)).toBeNull();
  });
});
