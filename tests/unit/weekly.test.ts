import { describe, expect, it } from "vitest";
import { lastWeek } from "@/jobs/weekly";

describe("last week, UK time", () => {
  it("runs Monday morning in winter and covers Monday to Sunday", () => {
    const w = lastWeek(new Date("2026-11-16T08:00:00Z"));
    expect(w.from.toISOString()).toBe("2026-11-09T00:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-11-16T00:00:00.000Z");
    expect(w.key).toBe("weekly_2026-11-09");
  });
  it("uses BST midnight in summer", () => {
    const w = lastWeek(new Date("2027-06-14T07:00:00Z"));
    expect(w.from.toISOString()).toBe("2027-06-06T23:00:00.000Z");
    expect(w.to.toISOString()).toBe("2027-06-13T23:00:00.000Z");
  });
  it("on the clocks-back week, starts at BST midnight and ends at GMT midnight", () => {
    const w = lastWeek(new Date("2026-10-26T08:00:00Z"));
    expect(w.from.toISOString()).toBe("2026-10-18T23:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-10-26T00:00:00.000Z");
  });
});
