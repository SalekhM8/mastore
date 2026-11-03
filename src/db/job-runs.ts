import { randomUUID } from "node:crypto";
import { db } from "./client";

/**
 * Leases and run records for the job runner (src/jobs/runner.ts). A lease is a row in
 * private.job_runs whose locked_until is in the future; whoever holds the token may finish it.
 * Works through any connection pooler, unlike session advisory locks.
 */

export interface JobRunRow {
  name: string;
  locked_until: Date | null;
  last_slot: Date | null;
  slot_attempts: number;
  last_started_at: Date | null;
  last_finished_at: Date | null;
  last_ok: boolean | null;
  last_error: string | null;
}

/** Take the lease for `name` for `ttlMs`. Returns the token, or null while someone else holds it. */
export async function acquireLease(name: string, ttlMs: number): Promise<string | null> {
  const token = randomUUID();
  const rows = await db()<{ name: string }[]>`
    insert into private.job_runs (name, locked_until, lease_token, last_started_at, updated_at)
    values (${name}, now() + make_interval(secs => ${ttlMs / 1000}), ${token}, now(), now())
    on conflict (name) do update
      set locked_until = excluded.locked_until, lease_token = excluded.lease_token,
          last_started_at = now(), updated_at = now()
      where private.job_runs.locked_until is null or private.job_runs.locked_until < now()
    returning name`;
  return rows.length > 0 ? token : null;
}

/** Give the lease back and record how the run went. A token that no longer holds it changes nothing. */
export async function releaseLease(
  name: string,
  token: string,
  result: { ok: boolean; error?: string },
): Promise<void> {
  await db()`
    update private.job_runs
    set locked_until = null, lease_token = null, last_finished_at = now(), last_ok = ${result.ok},
        last_error = ${result.ok ? null : (result.error ?? "failed").slice(0, 500)}, updated_at = now()
    where name = ${name} and lease_token = ${token}`;
}

export async function jobRuns(names: readonly string[]): Promise<Map<string, JobRunRow>> {
  if (names.length === 0) return new Map();
  const rows = await db()<JobRunRow[]>`
    select name, locked_until, last_slot, slot_attempts, last_started_at, last_finished_at, last_ok, last_error
    from private.job_runs where name = any(${names as string[]}::text[])`;
  return new Map(rows.map((r) => [r.name, r]));
}

/** Note that a scheduled run of `name` has started; returns the attempt number for its current slot. */
export async function startSlot(name: string): Promise<number> {
  const rows = await db()<{ slot_attempts: number }[]>`
    insert into private.job_runs (name, slot_attempts, updated_at) values (${name}, 1, now())
    on conflict (name) do update set slot_attempts = private.job_runs.slot_attempts + 1, updated_at = now()
    returning slot_attempts`;
  return rows[0]?.slot_attempts ?? 1;
}

/** The scheduled run for `slot` is finished (or given up on): the next one is the next slot. */
export async function finishSlot(name: string, slot: Date): Promise<void> {
  await db()`
    insert into private.job_runs (name, last_slot, slot_attempts, updated_at) values (${name}, ${slot}, 0, now())
    on conflict (name) do update set last_slot = ${slot}, slot_attempts = 0, updated_at = now()`;
}
