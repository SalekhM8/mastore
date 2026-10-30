import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { disconnectAccount, listAccountsForPull, upsertConnectedAccount } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { duePushJobIds } from "@/db/push-jobs";
import { pendingCancelRequests } from "@/db/sales";
import { insertWebhookReceipt } from "@/db/webhook-events";
import { setConnector } from "@/jobs/connectors";
import { checkAccountHealth } from "@/jobs/health";
import { processInbound } from "@/jobs/inbound";
import { runPushJob } from "@/jobs/push";
import { reconcileListingsForAccount } from "@/jobs/reconcile";
import { processWebhookReceipt } from "@/jobs/webhook-ingest";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/**
 * The job tier end to end against real Postgres with the in-memory connector:
 * inbound sale -> ledger -> push job -> connector call -> listing updated -> activity logged.
 */

let userA: string;
let wsA: string;
let fake: FakeConnector;

async function connectedAccount(workspaceId: string, externalAccountId: string) {
  const id = await upsertConnectedAccount({
    workspaceId,
    channel: "storefront",
    externalAccountId,
    displayName: "Fake store",
    marketplace: "GB",
    bundle: { accessToken: "tok", scopes: [] },
  });
  await sql`update public.channel_accounts set sync_enabled = true, status = 'healthy' where id = ${id}`;
  return id;
}

async function listingOn(
  workspaceId: string,
  accountId: string,
  skuId: string,
  externalListingId: string,
  title: string,
) {
  const [row] = await sql<{ id: string }[]>`
    insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity, title_snapshot)
    values (${workspaceId}, ${accountId}, ${skuId}, ${externalListingId}, 'active', true, 1, ${title}) returning id`;
  return row?.id as string;
}

async function accountRow(id: string) {
  const [row] = await sql`select * from public.channel_accounts where id = ${id}`;
  return row as never;
}

beforeAll(async () => {
  userA = await createUser();
  wsA = await createWorkspaceFor(userA);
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

describe("inbound sale through to push", () => {
  it("a sale on one storefront account delists the item on another and logs it", async () => {
    const f = await createListedProduct(wsA, "unique", []);
    const source = await connectedAccount(wsA, "store-src");
    const target = await connectedAccount(wsA, "store-dst");
    await listingOn(wsA, source, f.skuId, "src-1", "Nike Air Max");
    const targetListing = await listingOn(wsA, target, f.skuId, "dst-1", "Nike Air Max");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 1, key: `base:${f.skuId}` });

    const summary = await processInbound(
      await accountRow(source),
      [
        {
          type: "sale",
          externalOrderId: "o1",
          externalLineId: "l1",
          externalListingId: "src-1",
          quantity: 1,
          unitPrice: { amountMinor: 2500, currency: "GBP" },
          occurredAt: new Date().toISOString(),
        },
      ],
      "webhook",
    );
    expect(summary).toMatchObject({ applied: 1, duplicates: 0, unmatched: 0 });

    const jobs =
      await sql`select id, kind, status from public.push_jobs where channel_listing_id = ${targetListing} order by created_at`;
    // The import baseline queued a stock push; the sale's delist makes it stale.
    expect(jobs.map((j) => [j.kind, j.status])).toEqual([
      ["stock", "superseded"],
      ["delist", "succeeded"],
    ]);
    // The baseline's push to the selling shop was still queued with the old count: it now sends 0 instead.
    expect(fake.pushed).toEqual(
      expect.arrayContaining([
        { op: "delist", externalListingId: "dst-1", value: 0 },
        { op: "stock", externalListingId: "src-1", value: 0 },
      ]),
    );
    expect(fake.pushed).toHaveLength(2);

    const [l] =
      await sql`select status, pushed_quantity, applied_ledger_seq from public.channel_listings where id = ${targetListing}`;
    expect(l?.status).toBe("ended");
    expect(l?.pushed_quantity).toBe(0);
    expect(Number(l?.applied_ledger_seq)).toBeGreaterThan(0);

    const activity =
      await sql`select message, level from public.activity_log where workspace_id = ${wsA} and sku_id = ${f.skuId} order by created_at`;
    const messages = activity.map((a) => a.message);
    // Lines name the product as it is called in Mastore, and the order. The sale comes first; the
    // stock update and the ending are separate jobs, so either can be logged first.
    expect(messages[0]).toMatch(
      /1 × Test unique \w+ sold \(order o1\), stock now 0\. Updating 1 other marketplace and Storefront\./,
    );
    expect(messages.slice(1)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Test unique \w+ set to 0\./),
        expect.stringMatching(/Test unique \w+ ended after stock reached 0/),
      ]),
    );
    expect(messages).toHaveLength(3);
  });

  it("the same sale processed twice is a duplicate and creates no second push", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const source = await connectedAccount(wsA, "store-src2");
    const target = await connectedAccount(wsA, "store-dst2");
    await listingOn(wsA, source, f.skuId, "src-2", "Tee");
    const targetListing = await listingOn(wsA, target, f.skuId, "dst-2", "Tee");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 5, key: `base:${f.skuId}` });
    const sale = {
      type: "sale" as const,
      externalOrderId: "o2",
      externalLineId: "l1",
      externalListingId: "src-2",
      quantity: 2,
      unitPrice: { amountMinor: 900, currency: "GBP" as const },
      occurredAt: new Date().toISOString(),
    };
    const first = await processInbound(await accountRow(source), [sale], "webhook");
    const second = await processInbound(await accountRow(source), [sale], "poll");
    expect(first.applied).toBe(1);
    expect(second).toMatchObject({ applied: 0, duplicates: 1 });
    const jobs =
      await sql`select desired from public.push_jobs where channel_listing_id = ${targetListing} and kind = 'stock' and status <> 'superseded' order by created_at desc limit 1`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.desired).toEqual({ quantity: 3 });
  });

  it("a cancellation with no quantity puts back what the sale took (Amazon zeroes a cancelled line)", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const source = await connectedAccount(wsA, `store-cx-${randomUUID().slice(0, 6)}`);
    await listingOn(wsA, source, f.skuId, "cx-1", "Book");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 20, key: `base:${f.skuId}` });
    const at = new Date().toISOString();
    await processInbound(
      await accountRow(source),
      [
        {
          type: "sale",
          externalOrderId: "cx-o1",
          externalLineId: "cx-l1",
          externalListingId: "cx-1",
          quantity: 1,
          unitPrice: { amountMinor: 799, currency: "GBP" },
          occurredAt: at,
        },
      ],
      "poll",
    );
    const onHand = async () =>
      Number((await sql`select on_hand from public.sku_stock where sku_id = ${f.skuId}`)[0]?.on_hand);
    expect(await onHand()).toBe(19);
    const cancel = {
      type: "cancellation" as const,
      externalOrderId: "cx-o1",
      externalLineId: "cx-l1",
      quantity: 0,
      occurredAt: at,
    };
    expect(await processInbound(await accountRow(source), [cancel], "poll")).toMatchObject({ applied: 1 });
    expect(await onHand()).toBe(20);
    // Seen again on the next poll: nothing more comes back.
    expect(await processInbound(await accountRow(source), [cancel], "poll")).toMatchObject({
      applied: 0,
      duplicates: 1,
    });
    expect(await onHand()).toBe(20);
    // A cancellation for a line Mastore never saw sold changes nothing.
    const stray = { ...cancel, externalOrderId: "cx-o2", externalLineId: "cx-l9" };
    expect((await processInbound(await accountRow(source), [stray], "poll")).applied).toBe(0);
    expect(await onHand()).toBe(20);
  });

  it("the shop a sale came from is kept up to date without a push; a cancellation there is sent back to it", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const source = await connectedAccount(wsA, `store-own-${randomUUID().slice(0, 6)}`);
    const own = await listingOn(wsA, source, f.skuId, "own-1", "Book");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 15, key: `base:${f.skuId}` });
    // The baseline push has landed: nothing is on its way to this shop.
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id = ${own}`;
    const at = new Date().toISOString();
    const order = `own-o-${randomUUID().slice(0, 6)}`;
    const sale = {
      type: "sale" as const,
      externalOrderId: order,
      externalLineId: "own-l1",
      externalListingId: "own-1",
      quantity: 1,
      unitPrice: { amountMinor: 849, currency: "GBP" as const },
      occurredAt: at,
    };
    fake.pushed.length = 0;
    await processInbound(await accountRow(source), [sale], "poll");
    expect(fake.pushed).toEqual([]);
    const listing = async () =>
      (
        await sql`select l.desired_quantity, l.pushed_quantity, l.applied_ledger_seq, st.last_event_seq
        from public.channel_listings l join public.sku_stock st on st.sku_id = l.sku_id where l.id = ${own}`
      )[0];
    expect(await listing()).toMatchObject({ desired_quantity: 14, pushed_quantity: 14 });
    const afterSale = await listing();
    expect(Number(afterSale?.applied_ledger_seq)).toBe(Number(afterSale?.last_event_seq));

    await processInbound(
      await accountRow(source),
      [{ type: "cancellation", externalOrderId: order, externalLineId: "own-l1", quantity: 1, occurredAt: at }],
      "poll",
    );
    expect(fake.pushed).toEqual([{ op: "stock", externalListingId: "own-1", value: 15 }]);
    const afterCancel = await listing();
    expect(afterCancel).toMatchObject({ desired_quantity: 15, pushed_quantity: 15 });
    expect(Number(afterCancel?.applied_ledger_seq)).toBe(Number(afterCancel?.last_event_seq));
  });

  it("a buyer's cancellation request warns once, leaves stock alone, and clears when the cancellation lands", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const source = await connectedAccount(wsA, `store-cr-${randomUUID().slice(0, 6)}`);
    await listingOn(wsA, source, f.skuId, "cr-1", "Mug");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 5, key: `base:${f.skuId}` });
    const at = new Date().toISOString();
    const order = `cr-o-${randomUUID().slice(0, 6)}`;
    const line = `cr-l-${randomUUID().slice(0, 6)}`;
    const sale = {
      type: "sale" as const,
      externalOrderId: order,
      externalLineId: line,
      externalListingId: "cr-1",
      quantity: 1,
      unitPrice: { amountMinor: 500, currency: "GBP" as const },
      occurredAt: at,
    };
    const asked = { type: "cancel_requested" as const, externalOrderId: order, externalLineId: line, occurredAt: at };
    await processInbound(await accountRow(source), [sale, asked], "poll");
    expect(await processInbound(await accountRow(source), [asked], "webhook")).toMatchObject({ duplicates: 1 });
    const onHand = async () =>
      Number((await sql`select on_hand from public.sku_stock where sku_id = ${f.skuId}`)[0]?.on_hand);
    expect(await onHand()).toBe(4);
    const warned = await sql`select sku_id from public.activity_log
      where channel_account_id = ${source} and context->>'cancel_requested_line' = ${line}`;
    expect(warned).toHaveLength(1);
    expect(warned[0]?.sku_id).toBe(f.skuId);
    const mine = async () => (await pendingCancelRequests(wsA)).filter((p) => p.orderId === order);
    expect(await mine()).toHaveLength(1);
    await processInbound(
      await accountRow(source),
      [{ type: "cancellation", externalOrderId: order, externalLineId: line, quantity: 1, occurredAt: at }],
      "poll",
    );
    expect(await onHand()).toBe(5);
    expect(await mine()).toHaveLength(0);
  });

  it("a sale for an unknown listing raises an unmatched_sale incident and touches no stock", async () => {
    const source = await connectedAccount(wsA, "store-src3");
    const summary = await processInbound(
      await accountRow(source),
      [
        {
          type: "sale",
          externalOrderId: "o3",
          externalLineId: "l1",
          externalListingId: "nope",
          quantity: 1,
          unitPrice: { amountMinor: 100, currency: "GBP" },
          occurredAt: new Date().toISOString(),
        },
      ],
      "webhook",
    );
    expect(summary.unmatched).toBe(1);
    const inc =
      await sql`select kind from public.incidents where workspace_id = ${wsA} and channel_account_id = ${source}`;
    expect(inc.map((i) => i.kind)).toContain("unmatched_sale");
  });
});

describe("push retry policy against the database", () => {
  async function queuedJobFor(externalAccount: string) {
    const f = await createListedProduct(wsA, "stocked", []);
    const target = await connectedAccount(wsA, externalAccount);
    const listing = await listingOn(wsA, target, f.skuId, `l-${externalAccount}`, "Jacket");
    const r = await apply(sql, {
      workspaceId: wsA,
      skuId: f.skuId,
      kind: "restock",
      delta: 4,
      key: `restock:${f.skuId}`,
    });
    expect(r.job_ids).toHaveLength(1);
    return { jobId: r.job_ids[0] as string, listing, target, skuId: f.skuId };
  }

  it("a retryable failure schedules a retry and keeps the attempt count", async () => {
    const { jobId } = await queuedJobFor("store-r1");
    fake.failOnce({ kind: "retryable", message: "503 from channel" });
    const out = await runPushJob("storefront", jobId);
    expect(out.outcome).toBe("failed");
    const [j] =
      await sql`select status, attempts, next_attempt_at, last_error from public.push_jobs where id = ${jobId}`;
    expect(j?.status).toBe("failed");
    expect(j?.attempts).toBe(1);
    expect(new Date(j?.next_attempt_at as string).getTime()).toBeGreaterThan(Date.now());
    // Not due yet, so it cannot be claimed again.
    expect(await runPushJob("storefront", jobId)).toEqual({ outcome: "skipped", reason: "not_claimable" });
  });

  it("a terminal rejection kills the job, marks the listing and raises an incident", async () => {
    const { jobId, listing } = await queuedJobFor("store-r2");
    fake.failOnce({ kind: "terminal", code: "ended", messageForSeller: "Listing has ended on the channel." });
    const out = await runPushJob("storefront", jobId);
    expect(out).toEqual({ outcome: "dead", sideEffect: "listing_error" });
    const [l] = await sql`select status from public.channel_listings where id = ${listing}`;
    expect(l?.status).toBe("error");
    const inc = await sql`select kind from public.incidents where channel_listing_id = ${listing}`;
    expect(inc.map((i) => i.kind)).toEqual(["push_dead"]);
  });

  it("auth revoked stops the account", async () => {
    const { jobId, target } = await queuedJobFor("store-r3");
    fake.failOnce({ kind: "auth_revoked", message: "token invalid" });
    const out = await runPushJob("storefront", jobId);
    expect(out).toEqual({ outcome: "dead", sideEffect: "account_auth_revoked" });
    const [a] = await sql`select status from public.channel_accounts where id = ${target}`;
    expect(a?.status).toBe("auth_revoked");
  });

  it("an update the shop takes closes an old reconnect notice for that shop", async () => {
    const { jobId, target } = await queuedJobFor("store-r3b");
    await sql`insert into public.incidents (workspace_id, kind, channel_account_id) values (${wsA}, 'auth_revoked', ${target})`;
    expect((await runPushJob("storefront", jobId)).outcome).toBe("succeeded");
    const open = await sql`
      select 1 from public.incidents where channel_account_id = ${target} and kind = 'auth_revoked' and status <> 'resolved'`;
    expect(open).toHaveLength(0);
  });

  it("a job whose SKU has moved on is superseded without calling the channel", async () => {
    const { jobId, skuId } = await queuedJobFor("store-r4");
    // Park the job as a failed attempt awaiting retry, then move the SKU on so a newer job exists.
    await sql`update public.push_jobs set status = 'failed', attempts = 1, next_attempt_at = now() where id = ${jobId}`;
    await apply(sql, { workspaceId: wsA, skuId, kind: "sale", delta: -1, key: `sale:${skuId}` });
    const out = await runPushJob("storefront", jobId);
    expect(out).toEqual({ outcome: "superseded" });
    expect(fake.pushed).toEqual([]);
  });

  it("the kill switch leaves the job queued and untouched", async () => {
    const { jobId } = await queuedJobFor("store-r5");
    await sql`update public.connector_switches set push_enabled = false where channel = 'storefront'`;
    try {
      expect(await runPushJob("storefront", jobId)).toEqual({ outcome: "skipped", reason: "kill_switch" });
      const [j] = await sql`select status, attempts from public.push_jobs where id = ${jobId}`;
      expect(j).toEqual({ status: "queued", attempts: 0 });
    } finally {
      await sql`update public.connector_switches set push_enabled = true where channel = 'storefront'`;
    }
  });
});

describe("webhook receipt processing", () => {
  const evt_bad = `evt-bad-${randomUUID()}`;
  const evt_ok = `evt-ok-${randomUUID()}`;
  const evt_dup = `evt-dup-${randomUUID()}`;
  it("a receipt with a bad signature is rejected and never reaches the ledger", async () => {
    const id = await insertWebhookReceipt({
      channel: "storefront",
      externalEventId: evt_bad,
      headers: { "x-fake-signature": "nope" },
      body: JSON.stringify({ id: evt_bad, topic: "sale", events: [] }),
    });
    expect(id).not.toBeNull();
    const r = await processWebhookReceipt(id as string);
    expect(r.status).toBe("rejected");
  });

  it("a valid receipt without an account identifier is left for the order poll", async () => {
    const id = await insertWebhookReceipt({
      channel: "storefront",
      externalEventId: evt_ok,
      headers: { "x-fake-signature": "valid" },
      body: JSON.stringify({ id: evt_ok, topic: "sale", events: [] }),
    });
    const r = await processWebhookReceipt(id as string);
    expect(r).toMatchObject({ status: "unmatched", detail: "no_account_in_payload" });
  });

  it("a duplicate delivery is a no-op at the receipt", async () => {
    const body = JSON.stringify({ id: evt_dup, topic: "sale", events: [] });
    const first = await insertWebhookReceipt({ channel: "storefront", externalEventId: evt_dup, headers: {}, body });
    const second = await insertWebhookReceipt({ channel: "storefront", externalEventId: evt_dup, headers: {}, body });
    expect(first).not.toBeNull();
    expect(second).toBeNull();
  });
});

describe("listing reconciliation", () => {
  it("corrects a listing the channel shows higher than the ledger, at top priority", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, "store-rec1");
    const listing = await listingOn(wsA, acct, f.skuId, "rec-1", "Bag");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 2, key: `base:${f.skuId}` });
    // Baseline pushes are queued; mark them applied so nothing is "in flight".
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id = ${listing}`;
    await sql`update public.channel_listings set applied_ledger_seq = (select last_event_seq from public.sku_stock where sku_id = ${f.skuId}), desired_quantity = 2 where id = ${listing}`;
    fake.seedRemote("rec-1", 7);

    const r = await reconcileListingsForAccount(await accountRow(acct));
    expect(r).toEqual({ checked: 1, drift: 1, corrected: 1, followed: 0 });
    const jobs =
      await sql`select kind, priority, desired, status from public.push_jobs where channel_listing_id = ${listing} and status <> 'superseded' order by created_at desc limit 1`;
    expect(jobs).toEqual([{ kind: "stock", priority: 0, desired: { quantity: 2 }, status: "succeeded" }]);
    expect(fake.pushed).toContainEqual({ op: "stock", externalListingId: "rec-1", value: 2 });
    const [l] = await sql`select remote_quantity from public.channel_listings where id = ${listing}`;
    expect(l?.remote_quantity).toBe(7);
  });
});

describe("listing edits made on the channel", () => {
  it("follows a quantity the seller changed on the channel instead of reverting it", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, "store-edit1");
    const other = await connectedAccount(wsA, "store-edit2");
    const listing = await listingOn(wsA, acct, f.skuId, "edit-1", "Mug");
    const otherListing = await listingOn(wsA, other, f.skuId, "edit-2", "Mug");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 10, key: `base:${f.skuId}` });
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id in (${listing}, ${otherListing})`;
    await sql`update public.channel_listings set applied_ledger_seq = (select last_event_seq from public.sku_stock where sku_id = ${f.skuId}), desired_quantity = 10, pushed_quantity = 10 where id in (${listing}, ${otherListing})`;
    fake.seedRemote("edit-1", 6);
    fake.seedRemote("edit-2", 10);

    const r = await reconcileListingsForAccount(await accountRow(acct));
    expect(r).toEqual({ checked: 1, drift: 0, corrected: 0, followed: 1 });
    const [stock] = await sql`select on_hand from public.sku_stock where sku_id = ${f.skuId}`;
    expect(stock?.on_hand).toBe(6);
    expect(fake.pushed).not.toContainEqual(expect.objectContaining({ externalListingId: "edit-1" }));
    expect(fake.pushed).toContainEqual({ op: "stock", externalListingId: "edit-2", value: 6 });
    const [l] = await sql`select desired_quantity, pushed_quantity from public.channel_listings where id = ${listing}`;
    expect(l).toEqual({ desired_quantity: 6, pushed_quantity: 6 });

    const again = await reconcileListingsForAccount(await accountRow(acct));
    expect(again).toEqual({ checked: 1, drift: 0, corrected: 0, followed: 0 });
  });
});

describe("listing import", () => {
  it("turns remote listings into unmanaged products with baseline stock, and re-running changes nothing", async () => {
    const { runImport } = await import("@/jobs/import");
    const acct = await connectedAccount(wsA, "store-import1");
    fake.seedRemote("imp-1", 1);
    fake.seedRemote("imp-2", 4);
    const first = await runImport(await accountRow(acct));
    expect(first).toMatchObject({ pages: 1, seen: 2, created: 2, linked: 0, baselined: 2 });
    const listings =
      await sql`select managed, status, remote_quantity, sku_id from public.channel_listings where channel_account_id = ${acct} order by external_listing_id`;
    expect(listings.map((l) => [l.managed, l.status, l.remote_quantity])).toEqual([
      [false, "active", 1],
      [false, "active", 4],
    ]);
    const stock =
      await sql`select ss.on_hand, p.item_type from public.sku_stock ss join public.skus s on s.id = ss.sku_id join public.products p on p.id = s.product_id where ss.sku_id in ${sql(listings.map((l) => l.sku_id as string))} order by ss.on_hand`;
    expect(stock.map((r) => [r.on_hand, r.item_type])).toEqual([
      [1, "unique"],
      [4, "stocked"],
    ]);
    const jobs = await sql`select count(*)::int as n from public.push_jobs where channel_account_id = ${acct}`;
    expect(jobs[0]?.n).toBe(0);

    const second = await runImport(await accountRow(acct));
    expect(second).toMatchObject({ seen: 2, created: 0, linked: 2, baselined: 0 });
  });
});

describe("edits and removal", () => {
  it("a quantity edited on the marketplace becomes a manual adjustment and fans out to the other channels", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const ebayLike = await connectedAccount(wsA, "store-edit-src");
    const other = await connectedAccount(wsA, "store-edit-dst");
    await listingOn(wsA, ebayLike, f.skuId, "edit-src", "Tee");
    const otherListing = await listingOn(wsA, other, f.skuId, "edit-dst", "Tee");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 3, key: `base:${f.skuId}` });
    // Clear the baseline pushes so only the edit's fan-out is measured.
    await sql`update public.push_jobs set status = 'superseded' where channel_account_id in (${ebayLike}, ${other})`;
    fake.seedRemote("edit-src", 7);
    const summary = await processInbound(
      await accountRow(ebayLike),
      [{ type: "listing_changed", externalListingId: "edit-src", occurredAt: new Date().toISOString() }],
      "webhook",
    );
    expect(summary.applied).toBe(1);
    const [stock] = await sql`select on_hand from public.sku_stock where sku_id = ${f.skuId}`;
    expect(stock?.on_hand).toBe(7);
    const forOther =
      await sql`select kind, desired, status from public.push_jobs where channel_listing_id = ${otherListing} and status <> 'superseded' order by created_at desc limit 1`;
    expect(forOther).toEqual([{ kind: "stock", desired: { quantity: 7 }, status: "succeeded" }]);
    expect(fake.pushed).toContainEqual({ op: "stock", externalListingId: "edit-dst", value: 7 });
    const forSource =
      await sql`select count(*)::int as n from public.push_jobs where channel_account_id = ${ebayLike} and status = 'queued'`;
    expect(forSource[0]?.n).toBe(0);
  });

  it("a listing_update job sends the changed fields and records the new title and price", async () => {
    const { enqueueListingUpdateJob } = await import("@/db/push-jobs");
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, "store-upd");
    const listing = await listingOn(wsA, acct, f.skuId, "upd-1", "Old title");
    const jobId = await enqueueListingUpdateJob({
      workspaceId: wsA,
      channelAccountId: acct,
      channelListingId: listing,
      changes: { title: "New title", priceMinor: 999 },
      quantity: 1,
      ledgerSeq: 0,
    });
    const out = await runPushJob("storefront", jobId);
    expect(out).toEqual({ outcome: "succeeded" });
    expect(fake.pushed).toEqual([{ op: "update", externalListingId: "upd-1" }]);
    const [l] = await sql`select title_snapshot, price_minor from public.channel_listings where id = ${listing}`;
    expect(l).toEqual({ title_snapshot: "New title", price_minor: "999" });
  });

  it("a title the seller changed on the marketplace is kept: Mastore sends only the price", async () => {
    const { enqueueListingUpdateJob } = await import("@/db/push-jobs");
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, "store-own");
    const listing = await listingOn(wsA, acct, f.skuId, "own-1", "Old title");
    fake.editOnMarketplace("own-1", { title: "Title the seller wrote on the marketplace" });
    const jobId = await enqueueListingUpdateJob({
      workspaceId: wsA,
      channelAccountId: acct,
      channelListingId: listing,
      changes: { title: "Mastore title", priceMinor: 1299 },
      quantity: 1,
      ledgerSeq: 0,
    });
    expect(await runPushJob("storefront", jobId)).toEqual({ outcome: "succeeded" });
    const [l] =
      await sql`select title_snapshot, price_minor, own_fields from public.channel_listings where id = ${listing}`;
    expect(l).toEqual({
      title_snapshot: "Title the seller wrote on the marketplace",
      price_minor: "1299",
      own_fields: ["title"],
    });
  });
});

describe("a publish that can never finish", () => {
  it("marks the listing failed with the reason instead of leaving it on Publishing", async () => {
    const f = await createListedProduct(wsA, "unique", []);
    const acc = await connectedAccount(wsA, `create-dead-${randomUUID().slice(0, 6)}`);
    const [l] = await sql<{ id: string }[]>`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${wsA}, ${acc}, ${f.skuId}, ${`pending:${randomUUID()}`}, 'pending', true, 1) returning id`;
    const [job] = await sql<{ id: string }[]>`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired)
      values (${wsA}, ${acc}, ${l?.id as string}, 'listing_create', '{}'::jsonb) returning id`;
    fake.failOnce({ kind: "auth_revoked", message: "Token refused." });
    await runPushJob("storefront", job?.id as string);
    const [row] = await sql<
      { status: string }[]
    >`select status from public.channel_listings where id = ${l?.id as string}`;
    expect(row?.status).toBe("error");
  });
});

describe("price edits made on a marketplace that sends no message for them", () => {
  it("the regular listing check marks the price as the marketplace's own and shows the live price", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, `store-price-${randomUUID().slice(0, 6)}`);
    const listing = await listingOn(wsA, acct, f.skuId, "price-1", "Book C");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 2, key: `base:${f.skuId}` });
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id = ${listing}`;
    await sql`update public.channel_listings set price_minor = 5200, applied_ledger_seq = (select last_event_seq from public.sku_stock where sku_id = ${f.skuId}), desired_quantity = 2, pushed_quantity = 2 where id = ${listing}`;
    fake.seedRemote("price-1", 2);
    fake.editOnMarketplace("price-1", { priceMinor: 4500, title: "Book C" });

    await reconcileListingsForAccount(await accountRow(acct));
    const [l] = await sql<{ own_fields: string[]; price_minor: string }[]>`
      select own_fields, price_minor from public.channel_listings where id = ${listing}`;
    expect(l?.own_fields).toEqual(["price"]);
    expect(Number(l?.price_minor)).toBe(4500);

    // Changed again on the marketplace: already its own, so nothing new is kept, but the seller sees it.
    fake.editOnMarketplace("price-1", { priceMinor: 3900, title: "Book C" });
    await reconcileListingsForAccount(await accountRow(acct));
    const [again] = await sql<
      { price_minor: string }[]
    >`select price_minor from public.channel_listings where id = ${listing}`;
    expect(Number(again?.price_minor)).toBe(3900);
    const [line] = await sql<{ message: string }[]>`
      select message from public.activity_log where sku_id = ${f.skuId} and message like '%from £45.00 to £39.00%'`;
    expect(line?.message).toContain("Mastore keeps that on Storefront only");
    expect(line?.message).toMatch(/^Storefront: Test stocked \w+ had the price from £45\.00 to £39\.00 changed/);
  });
});

describe("removing a product", () => {
  it("ends its listings: the stock change to 0 never cancels the end", async () => {
    const { removeProduct } = await import("@/lib/operations/catalogue");
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, `store-rm-${randomUUID().slice(0, 6)}`);
    const listing = await listingOn(wsA, acct, f.skuId, `rm-${randomUUID().slice(0, 6)}`, "Book C");
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 4, key: `base:${f.skuId}` });
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id = ${listing}`;

    await removeProduct({ workspaceId: wsA, userId: userA }, f.productId);
    const jobs = await sql<{ kind: string; status: string }[]>`
      select kind, status from public.push_jobs where channel_listing_id = ${listing} and status <> 'succeeded' or
        (channel_listing_id = ${listing} and kind = 'delist')`;
    // The delist is what reaches the marketplace; the stock change to 0 it made moot is superseded.
    expect(jobs.filter((j) => j.kind === "delist").map((j) => j.status)).not.toContain("superseded");
    expect(jobs.filter((j) => j.kind === "stock").every((j) => j.status === "superseded")).toBe(true);
  });
});

describe("one marketplace's own price, set from Mastore", () => {
  it("changes only that listing, sends the price although it is the listing's own, and leaves the product alone", async () => {
    const { setListingOwn } = await import("@/lib/operations/catalogue");
    const f = await createListedProduct(wsA, "stocked", []);
    const a1 = await connectedAccount(wsA, `store-own-a-${randomUUID().slice(0, 6)}`);
    const a2 = await connectedAccount(wsA, `store-own-b-${randomUUID().slice(0, 6)}`);
    const ext = `own-${randomUUID().slice(0, 6)}`;
    const mine = await listingOn(wsA, a1, f.skuId, ext, "Book C");
    const other = await listingOn(wsA, a2, f.skuId, `${ext}-b`, "Book C");
    await sql`update public.channel_listings set price_minor = 5200 where id in (${mine}, ${other})`;
    fake.editOnMarketplace(ext, { priceMinor: 5200, title: "Book C" });

    await setListingOwn({ workspaceId: wsA, userId: userA }, f.productId, mine, { priceMinor: 4500 });
    expect(fake.pushed).toContainEqual(expect.objectContaining({ externalListingId: ext }));
    const rows = await sql<{ id: string; own_fields: string[]; price_minor: string }[]>`
      select id, own_fields, price_minor from public.channel_listings where id in (${mine}, ${other})`;
    const m = rows.find((r) => r.id === mine);
    const o = rows.find((r) => r.id === other);
    expect(m?.own_fields).toEqual(["price"]);
    expect(Number(m?.price_minor)).toBe(4500);
    expect(o?.own_fields ?? []).toEqual([]);
    expect(Number(o?.price_minor)).toBe(5200);
    const [p] = await sql<
      { base_price_minor: string }[]
    >`select base_price_minor from public.products where id = ${f.productId}`;
    expect(Number(p?.base_price_minor)).toBe(2500);
  });
});

describe("shop health", () => {
  it("a read that starts failing marks the shop as needing attention with the reason, and it clears itself", async () => {
    const acct = await connectedAccount(wsA, `store-health-${randomUUID().slice(0, 6)}`);
    fake.failReads = { kind: "terminal", code: "x.http_400", messageForSeller: "Invalid value (inventory)" };
    const bad = await checkAccountHealth(await accountRow(acct));
    expect("ok" in bad && bad.ok).toBe(false);
    const [a] = await sql<{ status: string }[]>`select status from public.channel_accounts where id = ${acct}`;
    expect(a?.status).toBe("degraded");
    const [line] = await sql<{ message: string }[]>`
      select message from public.activity_log where channel_account_id = ${acct} and level = 'error' order by created_at desc limit 1`;
    expect(line?.message).toContain("Mastore cannot read your orders. Invalid value (inventory)");

    fake.failReads = null;
    const good = await checkAccountHealth(await accountRow(acct));
    expect("ok" in good && good.ok).toBe(true);
    const [b] = await sql<{ status: string }[]>`select status from public.channel_accounts where id = ${acct}`;
    expect(b?.status).toBe("healthy");
  });

  it("a marketplace asking Mastore to slow down is not a failure", async () => {
    const acct = await connectedAccount(wsA, `store-busy-${randomUUID().slice(0, 6)}`);
    fake.failReads = { kind: "rate_limited", retryAfterMs: 1000 };
    const r = await checkAccountHealth(await accountRow(acct));
    fake.failReads = null;
    expect("ok" in r && r.ok).toBe(true);
  });
});

describe("hold back", () => {
  it("a shop is sent the real count less its hold-back, the check leaves that alone, and an edit there maps back", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const acct = await connectedAccount(wsA, `store-hold-${randomUUID().slice(0, 6)}`);
    await sql`update public.channel_accounts set account_settings = account_settings || ${sql.json({ defaults: { stock_buffer: "1" } })} where id = ${acct}`;
    const listing = await listingOn(wsA, acct, f.skuId, "hold-1", "Book");
    await sql`update public.push_jobs set status = 'succeeded' where channel_listing_id = ${listing}`;
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: 5, key: `base:${f.skuId}` });
    const [job] = await sql<{ id: string }[]>`
      select id from public.push_jobs where channel_listing_id = ${listing} and status = 'queued' and kind = 'stock' order by created_at desc limit 1`;
    expect(await runPushJob("storefront", job?.id as string)).toEqual({ outcome: "succeeded" });
    // 5 in stock, 1 held back: the shop shows 4.
    expect(fake.pushed.filter((p) => p.externalListingId === "hold-1").at(-1)?.value).toBe(4);

    await reconcileListingsForAccount(await accountRow(acct));
    const onHand = async () =>
      Number((await sql`select on_hand from public.sku_stock where sku_id = ${f.skuId}`)[0]?.on_hand);
    expect(await onHand()).toBe(5);
    const corrections =
      await sql`select 1 from public.activity_log where channel_account_id = ${acct} and message like ${"%Mastore is correcting it%"}`;
    expect(corrections).toHaveLength(0);

    // The seller types 6 on that shop: with 1 held back, that means 7 in stock.
    fake.seedRemote("hold-1", 6);
    await reconcileListingsForAccount(await accountRow(acct));
    expect(await onHand()).toBe(7);
  });
});

describe("sync stopped for billing", () => {
  it("skips the workspace's shops and holds its updates until sync is back on", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const acct = await connectedAccount(ws, `store-stop-${randomUUID().slice(0, 6)}`);
    const f = await createListedProduct(ws, "stocked", []);
    const listing = await listingOn(ws, acct, f.skuId, "stop-1", "Lamp");
    await sql`update public.workspaces set settings = settings || '{"sync_stopped_at":"2026-10-21T00:00:00Z"}'::jsonb where id = ${ws}`;
    await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "import_baseline", delta: 3, key: `base:${f.skuId}` });
    expect((await listAccountsForPull("storefront")).some((a) => a.id === acct)).toBe(false);
    expect((await duePushJobIds("storefront")).some((j) => j.channel_account_id === acct)).toBe(false);
    const [job] = await sql<{ id: string }[]>`select id from public.push_jobs where channel_listing_id = ${listing}`;
    fake.pushed.length = 0;
    expect(await runPushJob("storefront", job?.id as string)).toEqual({ outcome: "skipped", reason: "sync_stopped" });
    expect(fake.pushed).toEqual([]);
    const [held] = await sql`select status from public.push_jobs where id = ${job?.id as string}`;
    expect(held?.status).toBe("queued");

    await sql`update public.workspaces set settings = settings - 'sync_stopped_at' where id = ${ws}`;
    expect((await listAccountsForPull("storefront")).some((a) => a.id === acct)).toBe(true);
  });
});

describe("what a held-back shop was sent", () => {
  it("is recorded as the shown number, so the listing check compares like with like", async () => {
    const ws = await createWorkspaceFor(await createUser());
    const acct = await connectedAccount(ws, `store-held-${randomUUID().slice(0, 6)}`);
    await sql`update public.channel_accounts set account_settings = '{"defaults":{"stock_buffer":"1"}}'::jsonb where id = ${acct}`;
    const f = await createListedProduct(ws, "stocked", []);
    const listing = await listingOn(ws, acct, f.skuId, "held-1", "Vase");
    await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "import_baseline", delta: 5, key: `base:${f.skuId}` });
    const [job] = await sql<{ id: string }[]>`select id from public.push_jobs where channel_listing_id = ${listing}`;
    fake.pushed.length = 0;
    await runPushJob("storefront", job?.id as string);
    expect(fake.pushed).toEqual([{ op: "stock", externalListingId: "held-1", value: 4 }]);
    const [l] = await sql`select pushed_quantity from public.channel_listings where id = ${listing}`;
    expect(l?.pushed_quantity).toBe(4);
  });
});

describe("a stock change while a listing is still publishing", () => {
  async function publishing(onHand: number) {
    const f = await createListedProduct(wsA, "stocked", []);
    const acc = await connectedAccount(wsA, `race-${randomUUID().slice(0, 6)}`);
    await apply(sql, { workspaceId: wsA, skuId: f.skuId, kind: "import_baseline", delta: onHand, key: `b:${f.skuId}` });
    const [l] = await sql<{ id: string }[]>`
      insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity)
      values (${wsA}, ${acc}, ${f.skuId}, ${`pending:${randomUUID()}`}, 'pending', true, ${onHand}) returning id`;
    const [seq] = await sql<
      { s: string }[]
    >`select last_event_seq as s from public.sku_stock where sku_id = ${f.skuId}`;
    const [job] = await sql<{ id: string }[]>`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired, ledger_seq)
      values (${wsA}, ${acc}, ${l?.id as string}, 'listing_create', ${sql.json({ quantity: onHand, draft: { quantity: onHand } })}, ${Number(seq?.s)})
      returning id`;
    return { f, acc, listingId: l?.id as string, publishId: job?.id as string };
  }

  it("the publish still goes out, with the count as it is when it runs, and the listing goes live", async () => {
    const { f, listingId, publishId } = await publishing(3);
    // A sale elsewhere: the ledger sets the waiting publish aside and queues a stock change instead.
    const r = await apply(sql, {
      workspaceId: wsA,
      skuId: f.skuId,
      kind: "manual_adjust",
      delta: -1,
      key: `s:${randomUUID()}`,
    });
    const [publish] = await sql<{ status: string }[]>`select status from public.push_jobs where id = ${publishId}`;
    expect(publish?.status).toBe("superseded");
    const stockJob = r.job_ids[0] as string;
    expect(await runPushJob("storefront", stockJob)).toEqual({ outcome: "superseded" });

    const [after] = await sql<{ status: string; pushed_quantity: number; external_listing_id: string }[]>`
      select status, pushed_quantity, external_listing_id from public.channel_listings where id = ${listingId}`;
    expect(after?.status).toBe("active");
    expect(after?.external_listing_id.startsWith("pending:")).toBe(false);
    expect(after?.pushed_quantity).toBe(2);
  });

  it("a publish that waited behind newer stock changes is not dropped as stale", async () => {
    const { f, listingId, publishId } = await publishing(2);
    // Newer ledger event without the fan-out (as if the listing had not been picked up by it).
    await sql`update public.sku_stock set last_event_seq = last_event_seq + 5 where sku_id = ${f.skuId}`;
    expect((await runPushJob("storefront", publishId)).outcome).toBe("succeeded");
    const [after] = await sql<{ status: string }[]>`select status from public.channel_listings where id = ${listingId}`;
    expect(after?.status).toBe("active");
  });

  it("one that sold out while it waited is not published, and the product offers Try again", async () => {
    const { f, listingId, publishId } = await publishing(1);
    await sql`update public.sku_stock set on_hand = 0 where sku_id = ${f.skuId}`;
    expect((await runPushJob("storefront", publishId)).outcome).toBe("superseded");
    const [after] = await sql<{ status: string; last_error: { message?: string } | null }[]>`
      select status, last_error from public.channel_listings where id = ${listingId}`;
    expect(after?.status).toBe("error");
    expect(after?.last_error?.message).toMatch(/sold out before it went live/);
    // The marketplace never saw it: no "turned down" problem, nothing under Stopped updates.
    const incidents = await sql`select 1 from public.incidents where channel_listing_id = ${listingId}`;
    expect(incidents).toHaveLength(0);
  });

  it("a stock change while the publish is already under way waits for it, then goes", async () => {
    const { f, listingId, publishId } = await publishing(3);
    await sql`update public.push_jobs set status = 'running' where id = ${publishId}`;
    const r = await apply(sql, {
      workspaceId: wsA,
      skuId: f.skuId,
      kind: "manual_adjust",
      delta: -1,
      key: `s:${randomUUID()}`,
    });
    const stockJob = r.job_ids[0] as string;
    expect(await runPushJob("storefront", stockJob)).toEqual({ outcome: "skipped", reason: "publishing" });
    const [held] = await sql<{ status: string }[]>`select status from public.push_jobs where id = ${stockJob}`;
    expect(held?.status).toBe("queued");
    expect(listingId).toBeTruthy();
  });

  it("a product removed while its publish ran is ended on the marketplace once the publish lands", async () => {
    const { f, listingId, publishId } = await publishing(2);
    await sql`update public.channel_listings set status = 'ended' where id = ${listingId}`;
    await sql`update public.products set deleted_at = now() where id = ${f.productId}`;
    expect((await runPushJob("storefront", publishId)).outcome).toBe("succeeded");
    const ends = await sql<{ kind: string }[]>`
      select kind from public.push_jobs where channel_listing_id = ${listingId} and kind = 'delist'`;
    expect(ends).toHaveLength(1);
  });

  it("disconnecting the shop mid-publish leaves Try again, not Publishing for ever", async () => {
    const { acc, listingId, publishId } = await publishing(2);
    expect(await disconnectAccount(wsA, acc)).toBe(true);
    const [job] = await sql<{ status: string }[]>`select status from public.push_jobs where id = ${publishId}`;
    expect(job?.status).toBe("superseded");
    const [after] = await sql<{ status: string }[]>`select status from public.channel_listings where id = ${listingId}`;
    expect(after?.status).toBe("error");
  });
});

describe("sync off for one shop", () => {
  it("holds automatic stock changes there, but still sends what the seller did (an end, a publish)", async () => {
    const f = await createListedProduct(wsA, "stocked", []);
    const acc = await connectedAccount(wsA, `paused-${randomUUID().slice(0, 6)}`);
    const listing = await listingOn(wsA, acc, f.skuId, `p-${randomUUID().slice(0, 6)}`, "Mug");
    const jobs = await sql<{ id: string }[]>`
      insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired, status, next_attempt_at)
      values (${wsA}, ${acc}, ${listing}, 'stock', '{"quantity":1}'::jsonb, 'failed', now() - interval '1 minute'),
             (${wsA}, ${acc}, ${listing}, 'delist', '{}'::jsonb, 'failed', now() - interval '1 minute')
      returning id`;
    await sql`update public.channel_accounts set sync_enabled = false where id = ${acc}`;
    const due = (await duePushJobIds("storefront", 5000)).map((j) => j.id);
    expect(due).not.toContain(jobs[0]?.id);
    expect(due).toContain(jobs[1]?.id);
  });
});
