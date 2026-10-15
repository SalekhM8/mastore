import { describe, expect, it } from "vitest";
import { normaliseTitle, STRONG, suggestMatches, titleSimilarity } from "@/domain/catalogue/matching";

const item = (productId: string, account: string, title: string, extra: Record<string, unknown> = {}) => ({
  productId,
  accountIds: [account],
  title,
  ...extra,
});

describe("title similarity", () => {
  it("treats the same item worded differently as strong", () => {
    expect(titleSimilarity("Blue Ceramic Mug 350ml", "blue ceramic mug, 350 ml")).toBeGreaterThanOrEqual(STRONG);
    expect(titleSimilarity("Nike Air Max 90 UK 9 White", "White Nike Air Max 90 - UK 9")).toBeGreaterThanOrEqual(
      STRONG,
    );
    expect(
      titleSimilarity(
        "Harry Potter & the Philosopher's Stone Hardback",
        "Harry Potter and the Philosophers Stone hardback",
      ),
    ).toBeGreaterThanOrEqual(STRONG);
  });

  it("forgives a typo or a plural", () => {
    expect(titleSimilarity("Handmade soy candle lavender", "Handmade soy candles lavendar")).toBeGreaterThan(0.72);
  });

  it("never matches different sizes, quantities or colours", () => {
    expect(titleSimilarity("Nike Air Max 90 UK 9 White", "Nike Air Max 90 UK 10 White")).toBe(0);
    expect(titleSimilarity("Blue Ceramic Mug 350ml", "Blue Ceramic Mug 500ml")).toBe(0);
    expect(titleSimilarity("Red cotton tote bag", "Blue cotton tote bag")).toBe(0);
    expect(titleSimilarity("Pack of 2 phone cases", "Pack of 3 phone cases")).toBe(0);
  });

  it("keeps unrelated items apart", () => {
    expect(titleSimilarity("Blue ceramic mug", "Wooden chopping board")).toBeLessThan(0.3);
    expect(titleSimilarity("", "Blue mug")).toBe(0);
  });

  it("joins units to numbers and drops filler words", () => {
    expect(normaliseTitle("The 350 ml Mug for Tea, FREE P&P")).toEqual(["350ml", "mug", "tea"]);
  });
});

describe("suggestMatches", () => {
  it("pairs the same item across two marketplaces and leaves the rest alone", () => {
    const groups = suggestMatches([
      item("e1", "ebay", "Blue Ceramic Mug 350ml"),
      item("e2", "ebay", "Wooden chopping board oak"),
      item("t1", "etsy", "blue ceramic mug, 350 ml"),
      item("t2", "etsy", "Silver ring size M"),
    ]);
    expect(groups).toHaveLength(1);
    expect([...(groups[0]?.productIds ?? [])].sort()).toEqual(["e1", "t1"]);
    expect(groups[0]?.reason).toBe("title");
  });

  it("matches on barcode even when titles differ, and never across different barcodes", () => {
    const groups = suggestMatches([
      item("e1", "ebay", "Philosopher's Stone first edition", { barcode: "9780747532699" }),
      item("a1", "amazon", "Harry Potter Book 1", { barcode: "978-0747532699" }),
      item("e2", "ebay", "Blue mug", { barcode: "5012345678900" }),
      item("t2", "etsy", "Blue mug", { barcode: "5098765432109" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ reason: "barcode", score: 1 });
    expect([...(groups[0]?.productIds ?? [])].sort()).toEqual(["a1", "e1"]);
  });

  it("brings a third marketplace into the same group, one listing per account", () => {
    const groups = suggestMatches([
      item("e1", "ebay", "Lavender soy candle 200g"),
      item("t1", "etsy", "Lavender Soy Candle 200g"),
      item("k1", "tiktok", "lavender soy candle - 200 g"),
      item("e9", "ebay", "Lavender soy candle 200g gift"),
    ]);
    expect(groups).toHaveLength(1);
    const ids = [...(groups[0]?.productIds ?? [])].sort();
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(["t1", "k1"]));
  });

  it("never pairs two listings on the same account, or ones the seller said are different", () => {
    expect(suggestMatches([item("e1", "ebay", "Blue mug"), item("e2", "ebay", "Blue mug")])).toEqual([]);
    expect(
      suggestMatches([item("e1", "ebay", "Blue mug", { notSameAs: ["t1"] }), item("t1", "etsy", "Blue mug")]),
    ).toEqual([]);
  });
});
