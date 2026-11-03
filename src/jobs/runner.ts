import { after } from "next/server";
import { acquireLease, releaseLease } from "@/db/job-runs";
import { withContext } from "@/lib/log";

/**
 * How background work runs (docs/reliability-and-operations.md section 3). Two ways in:
 *
 * 1. Right away, after the response: a sale's stock change, a webhook, an import. `runSoon` hands the
 *    work to Next's `after()`, so the marketplace or the seller gets their answer first and the work
 *    carries on in the same function. Outside a request (tests, scripts) it runs inline.
 * 2. Once a minute: Supabase pg_cron posts to /api/jobs/tick, which runs whatever is due (see
 *    tick.ts). That is also the safety net for (1): every piece of work is a row first (push_jobs,
 *    webhook_events, an import marked queued), so if the function dies the tick finds it.
 *
 * `withLease` stops two runs of the same job, queue lane or import at once, across functions.
 */

const log = () => withContext({ channel: "jobs" });

/** Runs `fn` after the current response, or inline when there is no request. Never throws. */
export async function runSoon(label: string, fn: () => Promise<unknown>): Promise<"queued" | "ran"> {
  const guarded = async () => {
    try {
      await fn();
    } catch (e) {
      log().error({ err: e, job: label }, "background job failed");
    }
  };
  try {
    after(guarded);
    return "queued";
  } catch {
    // No request scope (a test or a script): nothing would keep the work alive afterwards.
    await guarded();
    return "ran";
  }
}

export type Leased<T> = { ran: true; value: T } | { ran: false; reason: "busy" };

/**
 * Runs `fn` holding the lease `name` for at most `ttlMs`. While someone else holds it, nothing runs.
 * A run that dies keeps the lease until it expires, so `ttlMs` must outlast the longest honest run
 * (functions stop at 300 s). Errors are rethrown after the lease is given back.
 */
export async function withLease<T>(name: string, ttlMs: number, fn: () => Promise<T>): Promise<Leased<T>> {
  const token = await acquireLease(name, ttlMs);
  if (!token) return { ran: false, reason: "busy" };
  try {
    const value = await fn();
    await releaseLease(name, token, { ok: true });
    return { ran: true, value };
  } catch (e) {
    await releaseLease(name, token, { ok: false, error: e instanceof Error ? e.message : String(e) }).catch(
      () => undefined,
    );
    throw e;
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
