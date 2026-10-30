import { describe, expect, it } from "vitest";
import { confirmationCode, confirmed } from "@/lib/mcp/confirm";

process.env.OAUTH_STATE_SECRET ??= "x".repeat(48);

describe("the seller's yes before removing or ending", () => {
  const now = Date.UTC(2026, 9, 29, 16, 0, 0);
  it("needs the code from the first answer, for the same action, workspace and target", () => {
    const code = confirmationCode("remove_product", "w1", "p1", now);
    expect(confirmed("remove_product", "w1", "p1", code, now)).toBe(true);
    expect(confirmed("remove_product", "w1", "p1", undefined, now)).toBe(false);
    expect(confirmed("remove_product", "w1", "p2", code, now)).toBe(false);
    expect(confirmed("remove_product", "w2", "p1", code, now)).toBe(false);
    expect(confirmed("end_listing", "w1", "p1", code, now)).toBe(false);
  });
  it("lasts at least 10 minutes and no more than 20", () => {
    const code = confirmationCode("remove_product", "w1", "p1", now);
    expect(confirmed("remove_product", "w1", "p1", code, now + 10 * 60_000)).toBe(true);
    expect(confirmed("remove_product", "w1", "p1", code, now + 21 * 60_000)).toBe(false);
  });
});
