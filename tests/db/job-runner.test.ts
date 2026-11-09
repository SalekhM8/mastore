import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeConnector } from "@/connectors/fake";
import { upsertConnectedAccount } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { acquireLease, releaseLease } from "@/db/job-runs";
import { reviveStuckPushJobs } from "@/db/push-jobs";
import { insertWebhookReceipt } from "@/db/webhook-events";
import { setConnector } from "@/jobs/connectors";
import { requestImport, resumeImports } from "@/jobs/import";
import { drainPushes, laneGapMs } from "@/jobs/push";
import { runSoon, withLease } from "@/jobs/runner";
import { dueScheduledJobs, runScheduled, SCHEDULE, type ScheduledJob } from "@/jobs/tick";
import { processWebhookNow, sweepWebhooks } from "@/jobs/webhook-ingest";
import { apply, createListedProduct, createUser, createWorkspaceFor, sql } from "./setup";

/**
 * The job runner that replaced Inngest (docs/reliability-and-operations.md section 3): leases,
 * push lanes, the webhook sweep, scheduled runs, stuck work and imports, against real Postgres.
 */

let ws: string;
let fake: FakeConnector;

async function shop(externalAccountId: string) {
  const id = await upsertConnectedAccount({
    workspaceId: ws,
    channel: "storefront",
    externalAccountId,
    displayName: "Fake store",
    marketplace: "GB",
    bundle: { accessToken: "tok", scopes: [] },
  });
  await sql`update public.channel_accounts set sync_enabled = true, status = 'healthy' where id = ${id}`;
  return id;
}

/** A shop with one listing and a stock change queued for it. */
async function queuedStockJob(externalAccountId: string) {
  const f = await createListedProduct(ws, "stocked", []);
  const acct = await shop(externalAccountId);
  const ext = `l-${externalAccountId}`;
  await sql`
    insert into public.channel_listings (workspace_id, channel_account_id, sku_id, external_listing_id, status, managed, desired_quantity, title_snapshot)
    values (${ws}, ${acct}, ${f.skuId}, ${ext}, 'active', true, 1, 'Jacket')`;
  const r = await apply(sql, { workspaceId: ws, skuId: f.skuId, kind: "restock", delta: 3, key: `restock:${f.skuId}` });
  return { acct, ext, jobId: r.job_ids[0] as string };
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

describe("leases", () => {
  it("one holder at a time; free again once released or expired", async () => {
    const name = `test:${randomUUID()}`;
    const a = await acquireLease(name, 60_000);
    expect(a).not.toBeNull();
    expect(await acquireLease(name, 60_000)).toBeNull();
    await releaseLease(name, a as string, { ok: true });
    const b = await acquireLease(name, 60_000);
    expect(b).not.toBeNull();
    await sql`update private.job_runs set locked_until = now() - interval '1 second' where name = ${name}`;
    expect(await acquireLease(name, 60_000)).not.toBeNull();
  });

  it("withLease skips while busy and gives the lease back after an error", async () => {
    const name = `test:${randomUUID()}`;
    const outer = await withLease(name, 60_000, () => withLease(name, 60_000, async () => "inner"));
    expect(outer).toEqual({ ran: true, value: { ran: false, reason: "busy" } });
    await expect(
      withLease(name, 60_000, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const [row] = await sql`select locked_until, last_ok, last_error from private.job_runs where name = ${name}`;
    expect(row).toMatchObject({ locked_until: null, last_ok: false, last_error: "boom" });
    expect((await withLease(name, 60_000, async () => 1)).ran).toBe(true);
  });

  it("runSoon runs inline when there is no request", async () => {
    let ran = false;
    expect(
      await runSoon("test", async () => {
        ran = true;
      }),
    ).toBe("ran");
    expect(ran).toBe(true);
    // A failing job is logged, never thrown at the caller.
    expect(
      await runSoon("test", async () => {
        throw new Error("x");
      }),
    ).toBe("ran");
  });
});

describe("push lanes", () => {
  it("a stock change made in Mastore is sent to the shop straight away", async () => {
    const j = await queuedStockJob(`lane-${randomUUID()}`);
    // apply() queues the job only; the lane sends it.
    await drainPushes({ accountIds: [j.acct] });
    const [row] = await sql`select status from public.push_jobs where id = ${j.jobId}`;
    expect(row?.status).toBe("succeeded");
    expect(fake.pushed).toContainEqual({ op: "stock", externalListingId: j.ext, value: 3 });
  });

  it("one lane per shop: a second run while the first holds the shop sends nothing", async () => {
    const j = await queuedStockJob(`lane-${randomUUID()}`);
    const token = await acquireLease(`push:${j.acct}`, 60_000);
    const r = await drainPushes({ accountIds: [j.acct] });
    expect(r).toMatchObject({ lanes: 1, sent: 0, busy: 1 });
    expect(fake.pushed).toHaveLength(0);
    await releaseLease(`push:${j.acct}`, token as string, { ok: true });
    expect((await drainPushes({ accountIds: [j.acct] })).sent).toBe(1);
  });

  it("spaces jobs by each marketplace's throttle", () => {
    expect(laneGapMs("tiktok")).toBe(1_000);
    expect(laneGapMs("ebay")).toBe(500);
    expect(laneGapMs("amazon")).toBe(250);
    expect(laneGapMs("onbuy")).toBe(18_000);
  });

  it("a stock update left running by a function that stopped is sent again", async () => {
    const j = await queuedStockJob(`stuck-${randomUUID()}`);
    await sql`update public.push_jobs set status = 'running', attempts = 1, started_at = now() - interval '11 minutes' where id = ${j.jobId}`;
    expect(await reviveStuckPushJobs()).toBeGreaterThanOrEqual(1);
    await drainPushes({ accountIds: [j.acct] });
    const [row] = await sql`select status, attempts from public.push_jobs where id = ${j.jobId}`;
    expect(row).toMatchObject({ status: "succeeded", attempts: 2 });
  });

  it("a publish left running is not sent again (the marketplace may have it)", async () => {
    const j = await queuedStockJob(`stuck-pub-${randomUUID()}`);
    await sql`update public.push_jobs set kind = 'listing_create', status = 'running', started_at = now() - interval '11 minutes' where id = ${j.jobId}`;
    await reviveStuckPushJobs();
    const [row] = await sql`select status from public.push_jobs where id = ${j.jobId}`;
    expect(row?.status).toBe("running");
  });
});

describe("webhook sweep", () => {
  async function receipt(minutesAgo: number) {
    const evt = `evt-${randomUUID()}`;
    const id = (await insertWebhookReceipt({
      channel: "storefront",
      externalEventId: evt,
      headers: { "x-fake-signature": "valid" },
      body: JSON.stringify({ id: evt, topic: "sale", events: [] }),
    })) as string;
    await sql`update public.webhook_events set received_at = now() - make_interval(mins => ${minutesAgo}) where id = ${id}`;
    return id;
  }
  const status = async (id: string) =>
    (await sql`select status, process_attempts from public.webhook_events where id = ${id}`)[0];

  it("processes a receipt nobody picked up, and leaves a brand-new one to its own run", async () => {
    const missed = await receipt(3);
    const fresh = await receipt(0);
    await sweepWebhooks(10_000);
    expect(await status(missed)).toMatchObject({ status: "unmatched", process_attempts: 1 });
    expect(await status(fresh)).toMatchObject({ status: "received", process_attempts: 0 });
  });

  it("one left part-way is processed in full again", async () => {
    const id = await receipt(20);
    await sql`update public.webhook_events set status = 'verified' where id = ${id}`;
    await sweepWebhooks(10_000);
    expect((await status(id))?.status).toBe("unmatched");
  });

  it("gives up after five tries", async () => {
    const id = await receipt(3);
    await sql`update public.webhook_events set process_attempts = 5 where id = ${id}`;
    expect(await processWebhookNow(id)).toEqual({ status: "failed", detail: "gave_up" });
    expect((await status(id))?.status).toBe("failed");
  });
});

describe("scheduled jobs", () => {
  it("every job the old runner had is scheduled, with a time the runner can read", async () => {
    const names = SCHEDULE.map((j) => j.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of ["lifecycle-emails", "weekly-sales-email", "listing-review-check", "poll-orders-amazon"]) {
      expect(names).toContain(n);
    }
    await expect(dueScheduledJobs(new Date())).resolves.toBeInstanceOf(Array);
  });

  it("a run that finishes moves on; one that fails is tried again, then skipped", async () => {
    const slot = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    let calls = 0;
    const ok: ScheduledJob = { name: `test-ok-${randomUUID()}`, cron: "* * * * *", run: async () => ++calls };
    expect(await runScheduled(ok, slot)).toBe(1);
    const [done] = await sql`select last_slot, slot_attempts from private.job_runs where name = ${ok.name}`;
    expect(done).toMatchObject({ last_slot: slot, slot_attempts: 0 });

    const bad: ScheduledJob = {
      name: `test-bad-${randomUUID()}`,
      cron: "* * * * *",
      run: async () => {
        throw new Error("down");
      },
    };
    await expect(runScheduled(bad, slot)).rejects.toThrow("down");
    let [row] = await sql`select last_slot, slot_attempts from private.job_runs where name = ${bad.name}`;
    expect(row).toMatchObject({ last_slot: null, slot_attempts: 1 });
    await expect(runScheduled(bad, slot)).rejects.toThrow("down");
    [row] = await sql`select last_slot, slot_attempts from private.job_runs where name = ${bad.name}`;
    expect(row).toMatchObject({ last_slot: slot, slot_attempts: 0 });
  });
});

describe("imports", () => {
  it("an import asked for with no request runs at once", async () => {
    const acct = await shop(`imp-${randomUUID()}`);
    fake.seedRemote(`r-${randomUUID()}`, 2);
    expect(await requestImport({ channelAccountId: acct, workspaceId: ws, channel: "storefront" })).toBe("ran");
    const [row] =
      await sql`select account_settings->'import'->>'state' as s from public.channel_accounts where id = ${acct}`;
    expect(row?.s).toBe("done");
  });

  it("one queued but never started is picked up by the tick", async () => {
    const acct = await shop(`imp-${randomUUID()}`);
    fake.seedRemote(`r-${randomUUID()}`, 1);
    await sql`
      update public.channel_accounts
      set account_settings = account_settings || jsonb_build_object('import', jsonb_build_object('state', 'queued', 'queued_at', (now() - interval '2 minutes')::text))
      where id = ${acct}`;
    expect(await resumeImports()).toBeGreaterThanOrEqual(1);
    const [row] =
      await sql`select account_settings->'import'->>'state' as s from public.channel_accounts where id = ${acct}`;
    expect(row?.s).toBe("done");
  });
});

describe("a whole tick", () => {
  it("sends due pushes, sweeps webhooks and runs what is due, and a second tick at once repeats nothing", async () => {
    const { tick } = await import("@/jobs/tick");
    const j = await queuedStockJob(`tick-${randomUUID()}`);
    const now = new Date();
    const first = await tick(now);
    expect(first).toHaveProperty("push");
    expect(first).toHaveProperty("webhooks");
    const [row] = await sql`select status from public.push_jobs where id = ${j.jobId}`;
    expect(row?.status).toBe("succeeded");
    const again = await tick(now);
    const scheduledAgain = Object.keys(again).filter(
      (k) => !["push", "webhooks", "imports", "stuck-pushes"].includes(k),
    );
    expect(scheduledAgain).toEqual([]);
    // A whole tick runs every scheduled job once: slower than the default 5 s when the full suite shares the database.
  }, 30_000);
});
