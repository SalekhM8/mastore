import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createProductWithSku } from "@/db/catalogue";
import { saveChoice } from "@/jobs/listing-plan";
import { createUser, createWorkspaceFor, sql } from "./setup";

/**
 * Sell on, 20 Oct 2026: the seller answered Etsy's questions, then picked a category. The answers were
 * then shown as a summary, not as fields, so the form sent the category alone, and saving it wiped them.
 */
afterAll(async () => {
  await sql.end();
});

describe("a marketplace's saved answers", () => {
  it("survive a save that sends only the category, and a new answer joins the rest", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const p = await createProductWithSku({
      workspaceId: ws,
      title: "Book",
      itemType: "stocked",
      priceMinor: 799,
      sku: "MAS-CH-1",
    });
    const account = randomUUID();
    await saveChoice(ws, p.productId, account, { values: { etsy_who_made: "i_did", etsy_is_supply: "false" } });
    await saveChoice(ws, p.productId, account, { category_id: "1126", category_name: "Children's Books", values: {} });
    await saveChoice(ws, p.productId, account, { values: { etsy_when_made: "2020_2026" } });
    const [row] = await sql<{ c: { category_id: string; values: Record<string, string> } }[]>`
      select attributes->'channels'->${account} as c from public.products where id = ${p.productId}`;
    expect(row?.c.category_id).toBe("1126");
    expect(row?.c.values).toEqual({ etsy_who_made: "i_did", etsy_is_supply: "false", etsy_when_made: "2020_2026" });
  });

  it("never land on another workspace's product", async () => {
    const mine = await createWorkspaceFor(await createUser());
    const theirs = await createWorkspaceFor(await createUser());
    const p = await createProductWithSku({
      workspaceId: theirs,
      title: "Mug",
      itemType: "stocked",
      priceMinor: 500,
      sku: "MAS-CH-2",
    });
    const account = randomUUID();
    await saveChoice(mine, p.productId, account, { category_id: "1", category_name: "Wrong", values: {} });
    const [row] = await sql`select attributes->'channels' as c from public.products where id = ${p.productId}`;
    expect(row?.c ?? null).toBeNull();
  });
});
