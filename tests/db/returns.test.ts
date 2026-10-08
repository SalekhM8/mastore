import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { upsertConnectedAccount } from "@/db/channel-accounts";
import { setConnector } from "@/jobs/connectors";
import { processInbound } from "@/jobs/inbound";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/** Returns wait for the seller; cancellations restock on their own. */

let ws: string;

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
});
beforeEach(() => setConnector("storefront", new FakeConnector()));
afterAll(async () => {
  setConnector("storefront", null);
  await sql.end();
});

async function soldOnce() {
  const f = await createListedProduct(ws, "stocked", []);
  const acct = await upsertConnectedAccount({
    workspaceId: ws,
    channel: "storefront",
    externalAccountId: `ret-${randomUUID().slice(0, 8)}`,
    displayName: "Store",
    marketplace: "GB",
    bundle: { accessToken: "t", scopes: [] },
  });
  await sql`update public.channel_accounts set sync_enabled = true, status = 'healthy' where id = ${acct}`;
  await sql`insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
            values (${ws}, ${acct}, ${f.skuId}, ${`L-${f.skuId}`}, 'active', true, 3)`;
  await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "manual_adjust", delta: 3, key: `seed-${f.skuId}` });
  const [row] = await sql`select * from public.channel_accounts where id = ${acct}`;
  const now = new Date().toISOString();
  await processInbound(
    row as never,
    [
      {
        type: "sale",
        externalOrderId: "O1",
        externalLineId: "O1-1",
        externalListingId: `L-${f.skuId}`,
        quantity: 1,
        unitPrice: { amountMinor: 500, currency: "GBP" },
        occurredAt: now,
      },
    ],
    "webhook",
  );
  return { f, row: row as never, now };
}

const onHand = async (skuId: string) =>
  Number((await sql`select on_hand from public.sku_stock where sku_id = ${skuId}`)[0]?.on_hand);

describe("returns", () => {
  it("a return does not restock; it waits as a pending request, once", async () => {
    const { f, row, now } = await soldOnce();
    expect(await onHand(f.skuId)).toBe(2);
    const ev = { type: "return" as const, externalOrderId: "O1", externalLineId: "O1-1", quantity: 1, occurredAt: now };
    const r1 = await processInbound(row, [ev], "poll");
    const r2 = await processInbound(row, [ev], "poll");
    expect(r1.applied).toBe(1);
    expect(r2.duplicates).toBe(1);
    expect(await onHand(f.skuId)).toBe(2);
    const reqs = await sql`select status, quantity from public.return_requests where sku_id = ${f.skuId}`;
    expect(reqs).toEqual([{ status: "pending", quantity: 1 }]);
  });

  it("a cancellation still restocks on its own", async () => {
    const { f, row, now } = await soldOnce();
    await processInbound(
      row,
      [{ type: "cancellation", externalOrderId: "O1", externalLineId: "O1-1", quantity: 1, occurredAt: now }],
      "poll",
    );
    expect(await onHand(f.skuId)).toBe(3);
  });
});
