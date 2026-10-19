import { describe, expect, it } from "vitest";
import { match } from "@/connectors/etsy/taxonomy";

const tree = {
  results: [
    {
      id: 1,
      name: "Weddings",
      children: [{ id: 2, name: "Gifts & Mementos", children: [{ id: 1669, name: "Guest Books" }] }],
    },
    {
      id: 3,
      name: "Books, Movies & Music",
      children: [
        {
          id: 4,
          name: "Books",
          children: [
            { id: 346, name: "Humor Books" },
            { id: 345, name: "History Books" },
          ],
        },
      ],
    },
  ],
};

describe("Etsy category matching", () => {
  it("puts a real Books category above Guest Books for a book with a vague title", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify(tree), { status: 200 })) as typeof fetch;
    const r = await match({ keystring: "k", fetch: fetchImpl } as never, "Book C");
    expect(r.kind).toBe("ok");
    expect(r.kind === "ok" && r.value[0]?.name.startsWith("Books, Movies & Music")).toBe(true);
  });
});
