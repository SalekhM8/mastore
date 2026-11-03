import { describe, expect, it } from "vitest";
import { cronMatches, decideRun, lastFireAt, parseCron } from "@/domain/ops/schedule";

const at = (iso: string) => new Date(iso);

describe("parseCron", () => {
  it("reads every expression the job runner uses", () => {
    for (const e of [
      "* * * * *",
      "*/2 * * * *",
      "*/5 * * * *",
      "*/10 * * * *",
      "*/30 * * * *",
      "17 * * * *",
      "41 */3 * * *",
      "23 3 * * *",
      "0 */6 * * *",
      "0 */12 * * *",
      "TZ=Europe/London 0 8 * * 1",
    ]) {
      expect(() => parseCron(e)).not.toThrow();
    }
  });
  it("refuses what it can't read", () => {
    expect(() => parseCron("* * * *")).toThrow();
    expect(() => parseCron("61 * * * *")).toThrow();
    expect(() => parseCron("*/0 * * * *")).toThrow();
    expect(() => parseCron("a * * * *")).toThrow();
  });
});

describe("cronMatches", () => {
  it("steps, lists and ranges", () => {
    const c = parseCron("*/15 9-10,14 * * *");
    expect(cronMatches(c, at("2026-11-03T09:45:00Z"))).toBe(true);
    expect(cronMatches(c, at("2026-11-03T14:00:00Z"))).toBe(true);
    expect(cronMatches(c, at("2026-11-03T09:46:00Z"))).toBe(false);
    expect(cronMatches(c, at("2026-11-03T11:00:00Z"))).toBe(false);
  });
  it("every three hours at 41", () => {
    const c = parseCron("41 */3 * * *");
    expect(cronMatches(c, at("2026-11-03T03:41:00Z"))).toBe(true);
    expect(cronMatches(c, at("2026-11-03T04:41:00Z"))).toBe(false);
  });
  it("reads a time zone: 8 am London on Mondays, in winter and in summer", () => {
    const c = parseCron("TZ=Europe/London 0 8 * * 1");
    expect(cronMatches(c, at("2026-11-02T08:00:00Z"))).toBe(true); // GMT
    expect(cronMatches(c, at("2026-07-06T07:00:00Z"))).toBe(true); // BST
    expect(cronMatches(c, at("2026-07-06T08:00:00Z"))).toBe(false);
    expect(cronMatches(c, at("2026-11-03T08:00:00Z"))).toBe(false); // Tuesday
  });
  it("Sunday as 0 or 7", () => {
    expect(cronMatches(parseCron("0 0 * * 7"), at("2026-11-01T00:00:00Z"))).toBe(true);
    expect(cronMatches(parseCron("0 0 * * 0"), at("2026-11-01T00:00:00Z"))).toBe(true);
  });
});

describe("lastFireAt", () => {
  it("is this minute when it fires now, else the latest before", () => {
    const c = parseCron("*/5 * * * *");
    expect(lastFireAt(c, at("2026-11-03T14:05:30Z"))?.toISOString()).toBe("2026-11-03T14:05:00.000Z");
    expect(lastFireAt(c, at("2026-11-03T14:09:59Z"))?.toISOString()).toBe("2026-11-03T14:05:00.000Z");
  });
  it("finds last week's Monday email", () => {
    const c = parseCron("TZ=Europe/London 0 8 * * 1");
    expect(lastFireAt(c, at("2026-11-08T20:00:00Z"))?.toISOString()).toBe("2026-11-02T08:00:00.000Z");
  });
});

describe("decideRun", () => {
  const every5 = parseCron("*/5 * * * *");
  it("runs a slot it has not done", () => {
    const d = decideRun(every5, at("2026-11-03T14:10:20Z"), at("2026-11-03T14:05:00Z"));
    expect(d).toEqual({ run: true, slot: at("2026-11-03T14:10:00Z") });
  });
  it("does not run a slot twice", () => {
    expect(decideRun(every5, at("2026-11-03T14:12:00Z"), at("2026-11-03T14:10:00Z")).run).toBe(false);
  });
  it("after an outage, runs once for the latest missed slot", () => {
    const d = decideRun(every5, at("2026-11-03T16:03:00Z"), at("2026-11-03T14:00:00Z"));
    expect(d).toEqual({ run: true, slot: at("2026-11-03T16:00:00Z") });
  });
  it("a job seen for the first time runs only if it is due right now", () => {
    const weekly = parseCron("TZ=Europe/London 0 8 * * 1");
    expect(decideRun(weekly, at("2026-11-04T10:00:00Z"), null)).toEqual({
      run: false,
      reason: "first_seen",
      slot: at("2026-11-02T08:00:00Z"),
    });
    expect(decideRun(weekly, at("2026-11-02T08:01:00Z"), null).run).toBe(true);
    expect(decideRun(every5, at("2026-11-03T14:06:00Z"), null).run).toBe(true);
  });
});
