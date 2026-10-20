import { describe, expect, it } from "vitest";
import { isIsbn, matchValue, resolveAll, resolveRequirement } from "@/domain/catalogue/requirements";

const mug = { title: "V&A William Morris Wild Tulip Fine Bone China Mugs, Set of 2", colour: "White", brand: "V&A" };

describe("filling marketplace requirements from one product", () => {
  it("uses shared details for the marketplace's own field names", () => {
    expect(resolveRequirement({ name: "Colour", required: true }, mug)).toBe("White");
    expect(resolveRequirement({ name: "Brand", required: false }, mug)).toBe("V&A");
    expect(resolveRequirement({ name: "EAN", required: false }, { ...mug, barcode: "5012345678900" })).toBe(
      "5012345678900",
    );
  });

  it("matches a listed value from the title when there is no shared detail", () => {
    expect(resolveRequirement({ name: "Type", required: true, values: ["Cup & Saucer", "Mug", "Teapot"] }, mug)).toBe(
      "Mug",
    );
    expect(matchValue(["Mug", "Travel Mug"], "Stainless travel mug 500ml")).toBe("Travel Mug");
    expect(matchValue(["Teapot"], "Bone china mug")).toBeUndefined();
  });

  it("saved answers win, then shop defaults, then Does not apply for MPN", () => {
    expect(resolveRequirement({ name: "Colour", required: true }, mug, { Colour: "Blue" })).toBe("Blue");
    expect(resolveRequirement({ name: "who_made", required: true, defaultValue: "i_did" }, mug)).toBe("i_did");
    expect(resolveRequirement({ name: "MPN", required: false }, mug)).toBe("Does not apply");
  });

  it("never guesses brand or origin from the title, and only fills required fields from it", () => {
    const china = { title: "Fine Bone China Mugs" };
    expect(resolveRequirement({ name: "Brand", required: true, values: ["Bone", "Wedgwood"] }, china)).toBeUndefined();
    expect(resolveRequirement({ name: "Country of Origin", required: true, values: ["China"] }, china)).toBeUndefined();
    expect(resolveRequirement({ name: "Set Includes", required: false, values: ["Mug"] }, china)).toBeUndefined();
    expect(resolveRequirement({ name: "Type", required: true, values: ["Mug"] }, china)).toBe("Mug");
  });

  it("selection-only fields only accept listed values", () => {
    const r = { name: "Size", required: true, selectionOnly: true, values: ["S", "M", "L"] };
    expect(resolveRequirement(r, { title: "Tee", size: "M" })).toBe("M");
    expect(resolveRequirement(r, { title: "Tee", size: "Medium-ish" })).toBeUndefined();
  });

  it("reports exactly the required fields it could not fill", () => {
    const r = resolveAll(
      [
        { name: "Type", required: true, values: ["Mug"] },
        { name: "Colour", required: true },
        { name: "Pattern", required: true },
        { name: "Theme", required: false },
      ],
      mug,
    );
    expect(r.values).toEqual({ Type: "Mug", Colour: "White" });
    expect(r.missing.map((m) => m.name)).toEqual(["Pattern"]);
  });

  it("a book's author, title and language fill eBay's book details without asking (20 Oct 2026)", () => {
    const book = {
      title: "Allah and Me-Autumn Edition",
      barcode: "9781036979959",
      author: "Sumiyyah Farooq",
      language: "English",
    };
    const r = resolveAll(
      [
        { name: "Author", required: true },
        { name: "Book Title", required: true },
        { name: "Language", required: true, values: ["English", "Arabic"] },
      ],
      book,
    );
    expect(r.values).toEqual({
      Author: "Sumiyyah Farooq",
      "Book Title": "Allah and Me-Autumn Edition",
      Language: "English",
    });
    expect(r.missing).toEqual([]);
  });

  it("knows an ISBN", () => {
    expect(isIsbn("9781036979959")).toBe(true);
    expect(isIsbn("978-1-0369-7995-9")).toBe(true);
    expect(isIsbn("0141036141")).toBe(true);
    expect(isIsbn("5012345678900")).toBe(false);
    expect(isIsbn(undefined)).toBe(false);
  });
});
