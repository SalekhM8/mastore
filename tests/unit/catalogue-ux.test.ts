import { describe, expect, it } from "vitest";
import { itemTypeForStock } from "@/domain/catalogue/item-type";
import { type Requirement, resolveAll, sharedFromAnswers } from "@/domain/catalogue/requirements";
import { asSentence, sentences } from "@/domain/catalogue/text";
import { holdBackNote } from "@/domain/ledger/buffer";

describe("where a filled value came from", () => {
  const product = { title: "Blue wool jumper size Medium", colour: "Blue" };
  it("labels the seller's answer, the product, a title guess, a shop default and 'Does not apply'", () => {
    const reqs: Requirement[] = [
      { name: "Colour", required: true },
      { name: "Size", required: true, selectionOnly: true, values: ["Small", "Medium", "Large"] },
      { name: "Material", required: true, values: ["Wool", "Cotton"] },
      { name: "Dispatch", required: true, defaultValue: "2 days" },
      { name: "MPN", required: true },
      { name: "Style", required: true },
    ];
    const r = resolveAll(reqs, product, { Style: "Casual" });
    expect(r.sources).toEqual({
      Colour: "product",
      Size: "title",
      Material: "title",
      Dispatch: "shop_default",
      MPN: "not_applicable",
      Style: "saved",
    });
    expect(r.missing).toEqual([]);
  });
});

describe("answers that fill the product's shared details", () => {
  it("takes colour, size, material and brand under any marketplace name", () => {
    expect(sharedFromAnswers({ Color: "Red", "UK Size": "10", "Upper Material": "Leather", Brand: "Clarks" })).toEqual({
      colour: "Red",
      size: "10",
      material: "Leather",
      brand: "Clarks",
    });
  });
  it("never takes size type, identifiers, 'Does not apply' or blanks", () => {
    expect(sharedFromAnswers({ "Size Type": "Regular", EAN: "123", MPN: "Does not apply", Colour: " " })).toEqual({});
    expect(sharedFromAnswers({ Brand: "Does not apply" })).toEqual({});
  });
});

describe("one-off or stocked", () => {
  it("a one-off item set above 1 becomes stocked; nothing else changes", () => {
    expect(itemTypeForStock("unique", 2)).toBe("stocked");
    expect(itemTypeForStock("unique", 1)).toBe("unique");
    expect(itemTypeForStock("unique", 0)).toBe("unique");
    expect(itemTypeForStock("stocked", 1)).toBe("stocked");
  });
});

describe("hold-back explained", () => {
  it("says how many the shop shows and why", () => {
    expect(holdBackNote(3, 1, "stocked", "Amazon")).toEqual({
      shown: 2,
      held: 1,
      text: "Shows 2: 1 held back on Amazon so the last unit can't sell twice.",
    });
    expect(holdBackNote(1, 1, "stocked", "Amazon")?.text).toBe(
      "Shows 0: 1 held back on Amazon so the last unit can't sell twice.",
    );
  });
  it("says nothing when the shop shows the real count", () => {
    expect(holdBackNote(3, 0, "stocked", "eBay")).toBeNull();
    expect(holdBackNote(1, 1, "unique", "Amazon")).toBeNull();
    expect(holdBackNote(0, 1, "stocked", "Amazon")).toBeNull();
  });
});

describe("reasons as sentences", () => {
  it("never gives 'photo., Pick'", () => {
    expect(sentences(["Add at least one photo.", "Pick a category.", "Brand is needed"])).toBe(
      "Add at least one photo. Pick a category. Brand is needed.",
    );
    expect(asSentence("  ")).toBe("");
    expect(asSentence("Ready?")).toBe("Ready?");
  });
});
