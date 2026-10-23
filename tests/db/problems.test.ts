import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { disconnectAccount, upsertConnectedAccount } from "@/db/channel-accounts";
import { db } from "@/db/client";
import {
  countOpenProblems,
  dismissIncident,
  listOpenProblems,
  problemSummary,
  raiseIncident,
  resolveLinkedUnmatchedSales,
} from "@/db/ops";
import { countStoppedUpdates, stoppedUpdates } from "@/db/push-jobs";
import { setConnector } from "@/jobs/connectors";
import { processInbound } from "@/jobs/inbound";
import { runPushJob } from "@/jobs/push";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/**
 * Problems (incidents) are one per cause, close themselves when the cause goes, and a reconnect
 * picks up where the shop left off without overriding the seller's sync switch.
 */

let ws: string;
let fake: FakeConnector;

const PROFILE = { displayName: "Fake store", marketplace: "GB", bundle: { accessToken: "tok", scopes: [] } };

async function account(externalAccountId = `store-${randomUUID().slice(0, 8)}`) {
  const id = await upsertConnectedAccount({ workspaceId: ws, channel: "storefront", externalAccountId, ...PROFILE });
  return { id, externalAccountId };
}

async function accountRow(id: string) {
  const [row] = await sql`select * from public.channel_accounts where id = ${id}`;
  return row as never;
}

/** A stocked product listed on one fake shop, with a stock update queued for it. */
async function queuedStockJob() {
  const f = await createListedProduct(ws, "stocked", []);
  const acct = await account();
  const [l] = await sql<{ id: string }[]>`
    insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity, title_snapshot)
    values (${ws}, ${acct.id}, ${f.skuId}, ${`ext-${randomUUID().slice(0, 8)}`}, 'active', true, 1, 'Jacket') returning id`;
  const r = await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "restock", delta: 3, key: `r:${randomUUID()}` });
  return { jobId: r.job_ids[0] as string, listing: l?.id as string, acct, skuId: f.skuId };
}

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
});
beforeEach(() => {
  fake = new FakeConnector();
  setConnector("storefront", fake);
});
afterAll(async () => {
  setConnector("storefront", null);
  await db().end();
  await sql.end();
});

describe("one problem per cause", () => {
  it("a repeat counts against the open problem instead of adding a row", async () => {
    const { id: acct } = await account();
    const first = await raiseIncident({
      workspaceId: ws,
      kind: "drift",
      channelAccountId: acct,
      details: { drifted: 4 },
    });
    const again = await raiseIncident({
      workspaceId: ws,
      kind: "drift",
      channelAccountId: acct,
      details: { drifted: 5 },
    });
    expect(first.fresh).toBe(true);
    expect(again).toEqual({ id: first.id, fresh: false });
    const rows = await sql<{ details: { count: number; drifted: number } }[]>`
      select details from public.incidents where channel_account_id = ${acct} and kind = 'drift'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.details).toMatchObject({ count: 2, drifted: 5 });
  });

  it("a different key is a different problem", async () => {
    const { id: acct } = await account();
    const a = await raiseIncident({ workspaceId: ws, kind: "unmatched_sale", channelAccountId: acct, key: "L1" });
    const b = await raiseIncident({ workspaceId: ws, kind: "unmatched_sale", channelAccountId: acct, key: "L2" });
    expect(a.id).not.toBe(b.id);
    expect(b.fresh).toBe(true);
  });

  it("a dismissed problem stays quiet if the same thing happens again soon", async () => {
    const { id: acct } = await account();
    const first = await raiseIncident({ workspaceId: ws, kind: "unmatched_sale", channelAccountId: acct, key: "L9" });
    expect(await dismissIncident(ws, first.id)).toBe(true);
    const again = await raiseIncident({ workspaceId: ws, kind: "unmatched_sale", channelAccountId: acct, key: "L9" });
    expect(again).toEqual({ id: first.id, fresh: false });
    const [row] = await sql`select status from public.incidents where id = ${first.id}`;
    expect(row?.status).toBe("resolved");
  });

  it("a dismiss only works inside the seller's own workspace", async () => {
    const { id: acct } = await account();
    const inc = await raiseIncident({ workspaceId: ws, kind: "drift", channelAccountId: acct });
    const other = await createWorkspaceFor(await createUser());
    expect(await dismissIncident(other, inc.id)).toBe(false);
  });

  it("a shop refusing its sign-in on every update raises one problem and one activity line", async () => {
    const a = await queuedStockJob();
    const b = await createListedProduct(ws, "stocked", []);
    const [l2] = await sql<{ id: string }[]>`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${ws}, ${a.acct.id}, ${b.skuId}, ${`ext-${randomUUID().slice(0, 8)}`}, 'active', true, 1) returning id`;
    const r2 = await apply(sql, {
      workspaceId: ws,
      skuId: b.skuId,
      kind: "restock",
      delta: 2,
      key: `r:${randomUUID()}`,
    });
    expect(l2?.id).toBeTruthy();
    fake.failOnce({ kind: "auth_revoked", message: "token invalid" });
    await runPushJob("storefront", a.jobId);
    fake.failOnce({ kind: "auth_revoked", message: "token invalid" });
    await runPushJob("storefront", r2.job_ids[0] as string);
    const incidents =
      await sql`select id from public.incidents where channel_account_id = ${a.acct.id} and kind = 'auth_revoked'`;
    expect(incidents).toHaveLength(1);
    const lines =
      await sql`select 1 from public.activity_log where channel_account_id = ${a.acct.id} and message like '%needs reconnecting%'`;
    expect(lines).toHaveLength(1);
  });
});

describe("problems close themselves", () => {
  it("a stopped update closes when a later update to the same listing goes through", async () => {
    const { jobId, listing, skuId } = await queuedStockJob();
    fake.failOnce({ kind: "terminal", code: "bad", messageForSeller: "Category is invalid." });
    await runPushJob("storefront", jobId);
    const [open] =
      await sql`select status from public.incidents where channel_listing_id = ${listing} and kind = 'push_dead'`;
    expect(open?.status).toBe("open");

    // The seller fixes it: the listing is live again and takes the next update.
    await sql`update public.channel_listings set status = 'active' where id = ${listing}`;
    const later = await apply(sql, { workspaceId: ws, skuId, kind: "restock", delta: 1, key: `r:${randomUUID()}` });
    await runPushJob("storefront", later.job_ids[0] as string);
    const [closed] =
      await sql`select status from public.incidents where channel_listing_id = ${listing} and kind = 'push_dead'`;
    expect(closed?.status).toBe("resolved");
  });

  it("an unmatched sale closes once its listing is linked to a product", async () => {
    const acct = await account();
    const ext = `unlinked-${randomUUID().slice(0, 6)}`;
    await processInbound(
      await accountRow(acct.id),
      [
        {
          type: "sale",
          externalOrderId: "o-un",
          externalLineId: "l1",
          externalListingId: ext,
          quantity: 1,
          unitPrice: { amountMinor: 100, currency: "GBP" },
          occurredAt: new Date().toISOString(),
        },
      ],
      "webhook",
    );
    expect(await resolveLinkedUnmatchedSales(ws, acct.id)).toBe(0);
    const f = await createListedProduct(ws, "stocked", []);
    await sql`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${ws}, ${acct.id}, ${f.skuId}, ${ext}, 'active', false, 0)`;
    expect(await resolveLinkedUnmatchedSales(ws, acct.id)).toBe(1);
  });
});

describe("needs attention", () => {
  it("counts a stopped update only until a later one for the same listing succeeds", async () => {
    const before = await countStoppedUpdates(ws);
    const { jobId, listing, skuId } = await queuedStockJob();
    fake.failOnce({ kind: "terminal", code: "bad", messageForSeller: "Nope." });
    await runPushJob("storefront", jobId);
    expect(await countStoppedUpdates(ws)).toBe(before + 1);
    expect((await stoppedUpdates(ws)).map((j) => j.id)).toContain(jobId);

    // The seller fixes it: the listing is live again and takes the next update.
    await sql`update public.channel_listings set status = 'active' where id = ${listing}`;
    const later = await apply(sql, { workspaceId: ws, skuId, kind: "restock", delta: 1, key: `r:${randomUUID()}` });
    await runPushJob("storefront", later.job_ids[0] as string);
    expect(await countStoppedUpdates(ws)).toBe(before);
    expect((await stoppedUpdates(ws)).map((j) => j.channel_listing_id)).not.toContain(listing);
  });
});

describe("reconnecting a shop", () => {
  it("keeps sync off when the seller had paused it", async () => {
    const acct = await account();
    await sql`update public.channel_accounts set sync_enabled = false, status = 'auth_revoked' where id = ${acct.id}`;
    await upsertConnectedAccount({
      workspaceId: ws,
      channel: "storefront",
      externalAccountId: acct.externalAccountId,
      ...PROFILE,
    });
    const [row] = await sql`select status, sync_enabled from public.channel_accounts where id = ${acct.id}`;
    expect(row).toMatchObject({ status: "healthy", sync_enabled: false });
  });

  it("turns sync back on for a shop that had been removed from Mastore", async () => {
    const acct = await account();
    await sql`update public.channel_accounts set sync_enabled = false, deleted_at = now(), status = 'disconnected' where id = ${acct.id}`;
    await upsertConnectedAccount({
      workspaceId: ws,
      channel: "storefront",
      externalAccountId: acct.externalAccountId,
      ...PROFILE,
    });
    const [row] = await sql`select sync_enabled, deleted_at from public.channel_accounts where id = ${acct.id}`;
    expect(row).toMatchObject({ sync_enabled: true, deleted_at: null });
  });

  it("sends again the update the lost sign-in stopped, and closes the sign-in problem", async () => {
    const { jobId, acct } = await queuedStockJob();
    fake.failOnce({ kind: "auth_revoked", message: "token invalid" });
    await runPushJob("storefront", jobId);
    const [dead] = await sql`select status from public.push_jobs where id = ${jobId}`;
    expect(dead?.status).toBe("dead");

    await upsertConnectedAccount({
      workspaceId: ws,
      channel: "storefront",
      externalAccountId: acct.externalAccountId,
      ...PROFILE,
    });
    const [job] = await sql`select status, attempts from public.push_jobs where id = ${jobId}`;
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    const [inc] =
      await sql`select status from public.incidents where channel_account_id = ${acct.id} and kind = 'auth_revoked'`;
    expect(inc?.status).toBe("resolved");
    const [row] = await sql`select status, sync_enabled from public.channel_accounts where id = ${acct.id}`;
    expect(row).toMatchObject({ status: "healthy", sync_enabled: true });
  });

  it("leaves an update the marketplace turned down where it is", async () => {
    const { jobId, acct } = await queuedStockJob();
    fake.failOnce({ kind: "terminal", code: "bad", messageForSeller: "Category is invalid." });
    await runPushJob("storefront", jobId);
    await upsertConnectedAccount({
      workspaceId: ws,
      channel: "storefront",
      externalAccountId: acct.externalAccountId,
      ...PROFILE,
    });
    const [job] = await sql`select status from public.push_jobs where id = ${jobId}`;
    expect(job?.status).toBe("dead");
  });
});

describe("a marketplace the seller stops using", () => {
  it("disconnecting it closes its problems, so nothing is left that can't be acted on", async () => {
    const mine = await createWorkspaceFor(await createUser());
    const gone = await upsertConnectedAccount({
      workspaceId: mine,
      channel: "storefront",
      externalAccountId: `store-${randomUUID().slice(0, 8)}`,
      ...PROFILE,
    });
    const kept = await upsertConnectedAccount({
      workspaceId: mine,
      channel: "storefront",
      externalAccountId: `store-${randomUUID().slice(0, 8)}`,
      ...PROFILE,
    });
    await raiseIncident({ workspaceId: mine, kind: "auth_revoked", channelAccountId: gone });
    await raiseIncident({ workspaceId: mine, kind: "drift", channelAccountId: gone });
    await raiseIncident({ workspaceId: mine, kind: "drift", channelAccountId: kept });
    await raiseIncident({ workspaceId: mine, kind: "oversell", channelAccountId: gone, key: "o-1" });
    expect(await countOpenProblems(mine)).toBe(4);

    expect(await disconnectAccount(mine, gone)).toBe(true);
    // The oversell is about a buyer's order the seller may still have to refund: it stays.
    const open = await sql<{ kind: string }[]>`
      select kind from public.incidents where channel_account_id = ${gone} and status <> 'resolved'`;
    expect(open.map((r) => r.kind)).toEqual(["oversell"]);
    expect(await countOpenProblems(mine)).toBe(2);
    expect((await listOpenProblems(mine)).map((p) => p.kind).sort()).toEqual(["drift", "oversell"]);
    const week = await problemSummary(mine, new Date(Date.now() - 7 * 86_400_000), new Date());
    expect(week.openProblems).toBe(2);
  });

  it("a problem left open on an account disconnected before that rule is not counted or shown", async () => {
    const mine = await createWorkspaceFor(await createUser());
    const gone = await upsertConnectedAccount({
      workspaceId: mine,
      channel: "storefront",
      externalAccountId: `store-${randomUUID().slice(0, 8)}`,
      ...PROFILE,
    });
    await raiseIncident({ workspaceId: mine, kind: "auth_revoked", channelAccountId: gone });
    await sql`update public.channel_accounts set deleted_at = now(), status = 'disconnected' where id = ${gone}`;
    expect(await countOpenProblems(mine)).toBe(0);
    expect(await listOpenProblems(mine)).toHaveLength(0);
  });
});
