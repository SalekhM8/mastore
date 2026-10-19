import { afterAll, describe, expect, it } from "vitest";
import { lowStock, salesSummary } from "@/db/sales";
import { createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** Sales figures from the ledger: cancelled and returned lines come off, days are zero-filled. */

afterAll(async () => {
  await sql.end();
});

const RUN = Math.random().toString(36).slice(2, 8);

describe("sales summary", () => {
  it("nets out cancellations and returns, splits by marketplace, and fills every day", async () => {
    const w = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(w, "stocked", ["ebay", "etsy"]);
    const ebay = f.accounts.ebay as string;
    const etsy = f.accounts.etsy as string;
    await sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'restock', 10, ${`r-${RUN}`}, 'test', null, null, now(), '{}'::jsonb)`;
    const sale = (acc: string, order: string, line: string, price: number) =>
      sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'sale', -1, ${`s-${RUN}-${order}-${line}`}, 'test', ${acc}, null, now(),
        ${sql.json({ external_order_id: order, external_line_id: line, unit_price_minor: price })})`;
    await sale(ebay, "E1", "1", 2000);
    await sale(ebay, "E2", "1", 2000);
    await sale(etsy, "T1", "1", 3000);
    await sale(etsy, "T2", "1", 3000);
    // E2 cancelled; T2 returned.
    await sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'cancellation', 1, ${`c-${RUN}`}, 'test', ${ebay}, null, now(),
      ${sql.json({ external_order_id: "E2", external_line_id: "1" })})`;
    await sql`insert into public.return_requests (workspace_id, channel_account_id, sku_id, external_order_id, external_line_id, quantity, occurred_at)
      values (${w}, ${etsy}, ${f.skuId}, 'T2', '1', 1, now())`;

    const to = new Date(Date.now() + 60_000);
    const from = new Date(to.getTime() - 7 * 86_400_000);
    const s = await salesSummary(w, from, to);
    expect(s.revenueMinor).toBe(5000);
    expect(s.orders).toBe(2);
    expect(s.units).toBe(2);
    expect(s.byMarketplace.map((m) => [m.channel, m.revenueMinor])).toEqual([
      ["etsy", 3000],
      ["ebay", 2000],
    ]);
    expect(s.bestSellers[0]?.units).toBe(2);
    expect(s.daily.length).toBeGreaterThanOrEqual(7);
    expect(s.daily.reduce((n, d) => n + d.revenueMinor, 0)).toBe(5000);
  });

  it("counts a sale that took the last item and zeroed the other marketplace as an oversell prevented", async () => {
    const w = await createWorkspaceFor(await createUser());
    const f = await createListedProduct(w, "unique", ["ebay", "etsy"]);
    await sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'restock', 1, ${`r2-${RUN}`}, 'test', null, null, now(), '{}'::jsonb)`;
    await sql`select public.apply_ledger_event(${w}, ${f.skuId}, 'sale', -1, ${`s2-${RUN}`}, 'test', ${f.accounts.ebay as string}, null, now(),
      ${sql.json({ external_order_id: "X", external_line_id: "1", unit_price_minor: 1500 })})`;
    const to = new Date(Date.now() + 60_000);
    const s = await salesSummary(w, new Date(to.getTime() - 86_400_000), to);
    expect(s.overSellsPrevented).toBe(1);
    // Sold out but still listed: the weekly email flags it.
    expect((await lowStock(w)).map((r) => r.onHand)).toEqual([0]);
  });
});
