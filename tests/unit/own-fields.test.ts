import { describe, expect, it } from "vitest";
import { changedOnMarketplace, fieldsTouched, withoutOwn } from "@/domain/listings/own-fields";

describe("own fields", () => {
  it("names the ownable fields an edit touches", () => {
    expect(fieldsTouched({ title: "a", priceMinor: 100, condition: "new" })).toEqual(["title", "price"]);
    expect(fieldsTouched({ description: "d", photoUrls: [] })).toEqual(["description"]);
    expect(fieldsTouched({ brand: "x" })).toEqual([]);
  });

  it("drops a listing's own fields from an edit and keeps the rest", () => {
    expect(withoutOwn({ title: "a", priceMinor: 100, brand: "b" }, ["price"])).toEqual({ title: "a", brand: "b" });
    expect(withoutOwn({ priceMinor: 100 }, ["price", "title"])).toEqual({});
  });

  it("sees a price set on the marketplace", () => {
    expect(
      changedOnMarketplace({
        channel: "ebay",
        lastKnown: { priceMinor: 5000, title: "Book" },
        live: { priceMinor: 4500, title: "Book" },
      }),
    ).toEqual(["price"]);
  });

  it("ignores our own edit echoing back before it was recorded", () => {
    expect(
      changedOnMarketplace({
        channel: "ebay",
        lastKnown: { priceMinor: 5000, title: "Book" },
        live: { priceMinor: 5299, title: "Book, first edition" },
        mastore: { priceMinor: 5299, title: "book,  first edition" },
      }),
    ).toEqual([]);
  });

  it("sees a title set on the marketplace, but never on Amazon, and ignores spacing and case", () => {
    const base = {
      lastKnown: { priceMinor: 5000, title: "Old title" },
      live: { priceMinor: 5000, title: "New title" },
    };
    expect(changedOnMarketplace({ channel: "etsy", ...base })).toEqual(["title"]);
    expect(changedOnMarketplace({ channel: "amazon", ...base })).toEqual([]);
    expect(
      changedOnMarketplace({
        channel: "tiktok",
        lastKnown: { priceMinor: 5000, title: "Old  Title" },
        live: { priceMinor: 5000, title: "old title" },
      }),
    ).toEqual([]);
  });

  it("does nothing when Mastore never knew a value, or the marketplace reports none", () => {
    expect(
      changedOnMarketplace({
        channel: "ebay",
        lastKnown: { priceMinor: null, title: null },
        live: { priceMinor: 4500, title: "Book" },
      }),
    ).toEqual([]);
    expect(
      changedOnMarketplace({
        channel: "ebay",
        lastKnown: { priceMinor: 5000, title: "Book" },
        live: { priceMinor: 0, title: "" },
      }),
    ).toEqual([]);
  });
});
