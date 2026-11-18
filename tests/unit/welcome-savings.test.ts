import { describe, expect, it } from "vitest";
import { PLANS } from "@/domain/plans";
import {
  article,
  listWords,
  MASTORE_YEAR_MINOR,
  NEW_ITEMS_PER_MONTH,
  ORDERS_PER_MONTH,
  volume,
  welcomeCategory,
  welcomeFacts,
  welcomeSavings,
  wholePounds,
} from "@/domain/welcome-savings";

const candle = welcomeCategory("candles");
const preloved = welcomeCategory("preloved");

describe("the welcome's savings", () => {
  it("works out the approved design's default answers: two sites, 100 orders, 60 new items", () => {
    const s = welcomeSavings({ places: 2, oneOff: false, ordersPerMonth: 100, newItemsPerMonth: 60 });
    expect(s.extra).toBe(1);
    expect(s.copyHoursMonth).toBe(6);
    expect(s.stockHoursMonth).toBeCloseTo(3.333, 3);
    expect(s.hoursSavedYear).toBe(90);
    expect(s.timeValueMinor).toBe(135_000);
    expect(s.doubleSalesYear).toBe(12);
    expect(s.doubleSalesValueMinor).toBe(30_000);
    expect(s.netMinor).toBe(135_000);
    expect(wholePounds(s.netMinor)).toBe("£1,350");
    expect(s.timesOver).toBe(5.5);
    expect(s.stockChangesMonth).toBe(100);
  });

  it("counts one-of-a-kind stock as likelier to sell twice, for each extra site", () => {
    const s = welcomeSavings({ places: 3, oneOff: true, ordersPerMonth: 200, newItemsPerMonth: 100 });
    expect(s.extra).toBe(2);
    expect(s.doubleSaleRate).toBe(0.015);
    expect(s.hoursSavedYear).toBe(320);
    expect(s.doubleSalesYear).toBe(72);
    expect(s.netMinor).toBe(480_000 + 180_000 - MASTORE_YEAR_MINOR);
    expect(s.timesOver).toBe(11.2);
  });

  it("treats one place (or none) as copying to a second site", () => {
    const one = welcomeSavings({ places: 1, oneOff: false, ordersPerMonth: 100, newItemsPerMonth: 60 });
    const none = welcomeSavings({ places: 0, oneOff: false, ordersPerMonth: 100, newItemsPerMonth: 60 });
    expect(one.places).toBe(1);
    expect(one.extra).toBe(1);
    expect(none).toEqual(one);
  });

  it("charges Mastore Growth, monthly, for a year", () => {
    expect(MASTORE_YEAR_MINOR).toBe(58_800);
  });

  it("writes money to the pound, minus sign first", () => {
    expect(wholePounds(123_456)).toBe("£1,235");
    expect(wholePounds(-47_300)).toBe("-£473");
    expect(wholePounds(0)).toBe("£0");
  });
});

describe("the welcome's facts", () => {
  const base = { places: 2, oneOff: false, ordersPerMonth: 100, newItemsPerMonth: 60 };

  it("shows the research, the seller's own hours, their stock changes and eBay's defect rule", () => {
    if (!candle) throw new Error("no candles category");
    const f = welcomeFacts({ ...base, category: candle, sellsOn: ["ebay", "etsy"] });
    expect(f.map((x) => x.num)).toEqual(["36%", "9 hours", "100", "0.5%"]);
    expect(f.map((x) => x.yours)).toEqual([false, true, true, false]);
    expect(f[1]?.text).toBe(
      "a month you spend copying 60 new listings to your other 1 site and fixing stock after 100 orders.",
    );
    expect(f[3]?.icon).toBe("ebay");
  });

  it("warns one-off sellers, and quotes Amazon's cancellation rule when there is no eBay", () => {
    if (!preloved) throw new Error("no preloved category");
    const f = welcomeFacts({ ...base, oneOff: true, category: preloved, sellsOn: ["amazon", "etsy"] });
    expect(f[2]?.num).toBe("1 of 1");
    expect(f[2]?.text).toContain("Most vintage and preloved stock is one of a kind.");
    expect(f[3]?.num).toBe("2.5%");
  });

  it("falls back to our estimate of items sold twice, at least one", () => {
    if (!candle) throw new Error("no candles category");
    const f = welcomeFacts({ ...base, places: 1, ordersPerMonth: 5, category: candle, sellsOn: ["etsy"] });
    expect(f[1]?.text).toContain("to a second site");
    expect(f[3]).toMatchObject({ yours: true, icon: "tag", num: "1" });
    const busy = welcomeFacts({ ...base, ordersPerMonth: 500, category: candle, sellsOn: ["etsy", "depop"] });
    expect(busy[3]?.num).toBe("60");
  });
});

describe("the welcome's answers", () => {
  it("keeps only known categories", () => {
    expect(welcomeCategory("books")?.label).toBe("Books & media");
    expect(welcomeCategory("cars")).toBeNull();
    expect(welcomeCategory(null)).toBeNull();
  });

  it("keeps only whole numbers inside each slider's range", () => {
    expect(volume("100", ORDERS_PER_MONTH)).toBe(100);
    expect(volume("1000", ORDERS_PER_MONTH)).toBe(1000);
    expect(volume("1005", ORDERS_PER_MONTH)).toBeNull();
    expect(volume("4", NEW_ITEMS_PER_MONTH)).toBeNull();
    expect(volume("60.5", NEW_ITEMS_PER_MONTH)).toBeNull();
    expect(volume("", NEW_ITEMS_PER_MONTH)).toBeNull();
    expect(volume(null, NEW_ITEMS_PER_MONTH)).toBeNull();
  });

  it("words the headline", () => {
    expect(listWords(["eBay"])).toBe("eBay");
    expect(listWords(["eBay", "Etsy", "Amazon"])).toBe("eBay, Etsy and Amazon");
    expect(article("handmade")).toBe("a");
    expect(article("antiques")).toBe("an");
  });
});

describe("the plan in the savings", () => {
  it("charges Starter for a shop within Starter's order limit, and Growth above it", () => {
    const small = welcomeSavings({ places: 2, oneOff: false, ordersPerMonth: 100, newItemsPerMonth: 60 });
    expect(small.planId).toBe("starter");
    expect(small.planYearMinor).toBe(PLANS.starter.monthly * 12);
    const big = welcomeSavings({ places: 2, oneOff: false, ordersPerMonth: 400, newItemsPerMonth: 60 });
    expect(big.planId).toBe("growth");
  });
  it("lets a tiny shop's saving fall to zero or below, which the screen shows as hours instead", () => {
    const tiny = welcomeSavings({ places: 1, oneOff: false, ordersPerMonth: 5, newItemsPerMonth: 5 });
    expect(tiny.netMinor).toBeLessThanOrEqual(0);
    expect(tiny.hoursSavedYear).toBeGreaterThan(0);
  });
});
