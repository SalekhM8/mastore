import { finishSlot, jobRuns, startSlot } from "@/db/job-runs";
import { reviveStuckPushJobs } from "@/db/push-jobs";
import { CHANNELS } from "@/domain/channels/types";
import { decideRun, parseCron } from "@/domain/ops/schedule";
import { withContext } from "@/lib/log";
import { runClosures } from "./closure";
import { checkAllShops } from "./health";
import { DISCOVERY, discoverListingsForChannel, resumeImports } from "./import";
import { lifecyclePass } from "./lifecycle";
import { copyOutsidePhotos } from "./photos";
import { drainPushes } from "./push";
import { LISTING_POLL_CRON, ORDER_POLL_CRON, pollOrdersForChannel, reconcileListingsForChannel } from "./reconcile";
import { retentionPass } from "./retention";
import { checkListingsInReview } from "./review";
import { withLease } from "./runner";
import { runSyncStop } from "./sync-stop";
import { sweepWebhooks } from "./webhook-ingest";
import { runWeeklyEmails } from "./weekly";

/**
 * The job runner's minute (docs/reliability-and-operations.md section 3). Supabase pg_cron posts to
 * /api/jobs/tick once a minute; the route answers at once and runs tick() after the response.
 *
 * Every tick, side by side: send due push jobs (one lane per shop), process webhook receipts that
 * were missed, resume imports that never started or stopped, put stuck stock updates back in the
 * queue, and run each scheduled job whose time has come. Every part is leased, so ticks that overlap
 * (a slow minute) never run the same thing twice at once.
 */

export interface ScheduledJob {
  readonly name: string;
  readonly cron: string;
  readonly run: () => Promise<unknown>;
}

/** Every scheduled job, with the times it ran on before (Inngest), unchanged. */
export const SCHEDULE: readonly ScheduledJob[] = [
  { name: "lifecycle-emails", cron: "7 * * * *", run: () => lifecyclePass() },
  { name: "sync-stop", cron: "17 * * * *", run: runSyncStop },
  { name: "workspace-closure", cron: "37 * * * *", run: () => runClosures() },
  { name: "weekly-sales-email", cron: "TZ=Europe/London 0 8 * * 1", run: () => runWeeklyEmails() },
  { name: "listing-review-check", cron: "*/2 * * * *", run: checkListingsInReview },
  { name: "shop-health-check", cron: "41 */3 * * *", run: checkAllShops },
  { name: "copy-outside-photos", cron: "*/10 * * * *", run: () => copyOutsidePhotos() },
  { name: "data-retention", cron: "23 3 * * *", run: retentionPass },
  ...CHANNELS.flatMap((c): ScheduledJob[] => [
    { name: `poll-orders-${c}`, cron: ORDER_POLL_CRON[c], run: () => pollOrdersForChannel(c) },
    { name: `reconcile-listings-${c}`, cron: LISTING_POLL_CRON[c], run: () => reconcileListingsForChannel(c) },
    { name: `discover-listings-${c}`, cron: DISCOVERY[c].cron, run: () => discoverListingsForChannel(c) },
  ]),
];

const PARSED = new Map(SCHEDULE.map((j) => [j.name, parseCron(j.cron)]));

/** A scheduled run outlasting this has stopped (functions stop at 300 s): the lease frees itself. */
const JOB_LEASE_MS = 6 * 60_000;
/** Tries at one scheduled time before it is skipped for the next one. */
const MAX_SLOT_ATTEMPTS = 2;
/** The tick's own parts: one minute's work, so the next tick takes over. */
const PART_BUDGET_MS = 50_000;

export async function tick(now = new Date()): Promise<Record<string, unknown>> {
  const log = withContext({ channel: "jobs" });
  const parts: [string, () => Promise<unknown>][] = [
    ["push", () => drainPushes({ budgetMs: PART_BUDGET_MS })],
    ["webhooks", () => leased("tick:webhooks", () => sweepWebhooks(PART_BUDGET_MS))],
    ["imports", () => leased("tick:imports", resumeImports)],
    ["stuck-pushes", () => leased("tick:stuck-pushes", reviveStuckPushJobs)],
    ...(await dueScheduledJobs(now)).map((d): [string, () => Promise<unknown>] => [
      d.job.name,
      () => runScheduled(d.job, d.slot),
    ]),
  ];
  const settled = await Promise.allSettled(parts.map(([, run]) => run()));
  const out: Record<string, unknown> = {};
  settled.forEach((r, i) => {
    const name = parts[i]?.[0] as string;
    if (r.status === "fulfilled") out[name] = r.value;
    else {
      out[name] = { error: r.reason instanceof Error ? r.reason.message : String(r.reason) };
      log.error({ err: r.reason, job: name }, "job failed");
    }
  });
  return out;
}

async function leased<T>(name: string, fn: () => Promise<T>): Promise<T | { skipped: "busy" }> {
  const r = await withLease(name, PART_BUDGET_MS + 60_000, fn);
  return r.ran ? r.value : { skipped: "busy" };
}

/** Scheduled jobs due now. A job seen for the first time has its latest time noted, not run. */
export async function dueScheduledJobs(now: Date): Promise<{ job: ScheduledJob; slot: Date }[]> {
  const runs = await jobRuns(SCHEDULE.map((j) => j.name));
  const due: { job: ScheduledJob; slot: Date }[] = [];
  for (const job of SCHEDULE) {
    const d = decideRun(PARSED.get(job.name) as never, now, runs.get(job.name)?.last_slot ?? null);
    if (d.run) due.push({ job, slot: d.slot });
    else if (d.reason === "first_seen" && d.slot) await finishSlot(job.name, d.slot);
  }
  return due;
}

/**
 * One scheduled run under its lease. Done, it moves the job on to its next time; failed or stopped,
 * it is tried again, and after MAX_SLOT_ATTEMPTS it moves on anyway so one bad run can't repeat
 * every minute.
 */
export async function runScheduled(job: ScheduledJob, slot: Date): Promise<unknown> {
  const r = await withLease(job.name, JOB_LEASE_MS, async () => {
    const attempt = await startSlot(job.name);
    // Runs that stopped without finishing (the 300 s limit) count too.
    if (attempt > MAX_SLOT_ATTEMPTS) {
      await finishSlot(job.name, slot);
      return { skipped: "gave_up" };
    }
    try {
      const value = await job.run();
      await finishSlot(job.name, slot);
      return value;
    } catch (e) {
      if (attempt >= MAX_SLOT_ATTEMPTS) await finishSlot(job.name, slot);
      throw e;
    }
  });
  return r.ran ? r.value : { skipped: "busy" };
}
