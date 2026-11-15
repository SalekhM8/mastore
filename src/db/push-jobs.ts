import type { Channel } from "@/domain/channels/types";
import type { JobTransition } from "@/domain/push/retry";
import { db, json } from "./client";

export interface PushJobRow {
  id: string;
  workspace_id: string;
  channel_account_id: string;
  channel_listing_id: string;
  kind: "stock" | "price" | "listing_create" | "listing_update" | "delist" | "relist";
  desired: { quantity?: number; price_minor?: number; draft?: unknown; changes?: Record<string, unknown> };
  ledger_seq: string; // bigint comes back as string
  priority: number;
  status: "queued" | "running" | "succeeded" | "failed" | "superseded" | "dead";
  attempts: number;
  next_attempt_at: Date;
  last_error: unknown;
}

/** Atomically move a due job to running. Returns null if someone else got it or it is not due. */
export async function claimPushJob(jobId: string): Promise<PushJobRow | null> {
  const rows = await db()<PushJobRow[]>`select * from public.claim_push_job(${jobId})`;
  return rows[0] ?? null;
}

export async function finishPushJob(jobId: string, t: JobTransition): Promise<void> {
  const sql = db();
  switch (t.status) {
    case "succeeded":
      await sql`update public.push_jobs set status = 'succeeded', finished_at = now(), last_error = null where id = ${jobId}`;
      return;
    case "failed":
      await sql`update public.push_jobs set status = 'failed', next_attempt_at = ${t.nextAttemptAt}, last_error = ${json(sql, t.error)} where id = ${jobId}`;
      return;
    case "dead":
      await sql`update public.push_jobs set status = 'dead', finished_at = now(), last_error = ${json(sql, t.error)} where id = ${jobId}`;
      return;
  }
}

export async function markSuperseded(jobId: string): Promise<void> {
  await db()`update public.push_jobs set status = 'superseded', finished_at = now() where id = ${jobId}`;
}

/** How long a stock change waits for a publish under way before it is tried again. */
export const PUBLISH_WAIT_MS = 30_000;

/** Whether a publish for this listing is waiting, running or being tried again. */
export async function publishInFlight(listingId: string): Promise<boolean> {
  const rows = await db()`
    select 1 from public.push_jobs
    where channel_listing_id = ${listingId} and kind = 'listing_create' and status in ('queued', 'running', 'failed')
    limit 1`;
  return rows.length > 0;
}

/**
 * Puts a listing's publish back in the queue after a stock change set it aside (the ledger's fan-out
 * replaces a waiting job of another kind). Nothing when another publish for it is already on its way.
 * Returns the publish job's id, or null.
 */
export async function revivePublish(listingId: string): Promise<string | null> {
  const rows = await db()<{ id: string }[]>`
    update public.push_jobs set status = 'queued', attempts = 0, next_attempt_at = now(), finished_at = null, last_error = null
    where id = (select id from public.push_jobs
                where channel_listing_id = ${listingId} and kind = 'listing_create' and status = 'superseded'
                order by created_at desc limit 1)
      and not exists (select 1 from public.push_jobs n
                      where n.channel_listing_id = ${listingId} and n.kind = 'listing_create'
                        and n.status in ('queued', 'running', 'failed'))
      -- Not for a listing whose product was removed, or one that is no longer waiting to publish.
      and exists (select 1 from public.channel_listings l
                  join public.skus s on s.id = l.sku_id and s.deleted_at is null
                  join public.products p on p.id = s.product_id and p.deleted_at is null
                  where l.id = ${listingId} and l.status = 'pending')
    returning id`;
  return rows[0]?.id ?? null;
}

/**
 * Ids of jobs for a channel that are due now, most urgent first; only one shop's when `accountId` is
 * given. What the job runner's push lanes work through.
 */
export async function duePushJobIds(
  channel: Channel,
  limit = 200,
  accountId: string | null = null,
): Promise<{ id: string; channel_account_id: string }[]> {
  return db()<{ id: string; channel_account_id: string }[]>`
    select j.id, j.channel_account_id
    from public.push_jobs j
    join public.channel_accounts a on a.id = j.channel_account_id
    where a.channel = ${channel}
      and (${accountId}::uuid is null or j.channel_account_id = ${accountId}::uuid)
      -- Sync off pauses automatic stock changes; the seller's own publish, edit and end still go.
      and (a.sync_enabled or j.kind not in ('stock', 'relist'))
      and a.deleted_at is null and a.status in ('healthy','degraded','connecting')
      and not exists (select 1 from public.workspaces sw where sw.id = a.workspace_id and sw.settings ? 'sync_stopped_at')
      and j.status in ('queued','failed')
      and j.next_attempt_at <= now()
    order by j.priority, j.next_attempt_at
    limit ${limit}`;
}

/**
 * Shops with jobs due now, by channel: the job runner opens one lane per shop (per app for Etsy).
 * Only the given shops when `accountIds` is set. Same conditions as duePushJobIds.
 */
export async function shopsWithDuePushJobs(
  accountIds: readonly string[] | null = null,
): Promise<{ channel: Channel; channel_account_id: string }[]> {
  return db()<{ channel: Channel; channel_account_id: string }[]>`
    select distinct a.channel, j.channel_account_id
    from public.push_jobs j
    join public.channel_accounts a on a.id = j.channel_account_id
    where (${accountIds === null}::boolean or j.channel_account_id = any(${(accountIds ?? []) as string[]}::uuid[]))
      and (a.sync_enabled or j.kind not in ('stock', 'relist'))
      and a.deleted_at is null and a.status in ('healthy','degraded','connecting')
      and not exists (select 1 from public.workspaces sw where sw.id = a.workspace_id and sw.settings ? 'sync_stopped_at')
      and j.status in ('queued','failed')
      and j.next_attempt_at <= now()`;
}

/** A job running this long was left part-way: its function stopped (a deploy, the 300 s limit). */
export const STUCK_AFTER_MS = 10 * 60_000;

/**
 * Puts stock, price and detail updates left part-way back in the queue. Sending them again is safe:
 * each sets a value, so a second send changes nothing. Publishes and ends are not resent, because
 * the marketplace may have acted on the first; they stay as they are for a person to look at.
 * Returns how many were put back.
 */
export async function reviveStuckPushJobs(): Promise<number> {
  const sql = db();
  const rows = await sql`
    update public.push_jobs
    set status = 'failed', next_attempt_at = now(),
        last_error = ${json(sql, { kind: "retryable", message: "Stopped part-way; sending again." })}
    where status = 'running' and kind in ('stock', 'price', 'listing_update')
      and started_at < now() - make_interval(secs => ${STUCK_AFTER_MS / 1000})
    returning id`;
  return rows.length;
}

/** Put a job back to queued after a transient failure to even claim it (e.g. kill switch on). */
export async function deferPushJob(jobId: string, untilMs: number): Promise<void> {
  await db()`update public.push_jobs set status = 'queued', next_attempt_at = now() + make_interval(secs => ${untilMs / 1000}) where id = ${jobId} and status = 'running'`;
}

/** Enqueue a listing_create job carrying the draft the connector will publish. */
export async function enqueueListingCreateJob(input: {
  workspaceId: string;
  channelAccountId: string;
  channelListingId: string;
  draft: unknown;
  quantity: number;
  ledgerSeq: number;
}): Promise<string> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired, ledger_seq, priority)
    values (${input.workspaceId}, ${input.channelAccountId}, ${input.channelListingId}, 'listing_create',
            ${json(sql, { quantity: input.quantity, draft: input.draft })}, ${input.ledgerSeq}, 3)
    on conflict (channel_listing_id, kind) where status = 'queued'
    do update set desired = excluded.desired, ledger_seq = excluded.ledger_seq, next_attempt_at = now()
    returning id`;
  const row = rows[0];
  if (!row) throw new Error("enqueueListingCreateJob returned no row");
  return row.id;
}

/** Enqueue (or coalesce into) a stock push for one listing. Used by reconciliation only. */
export async function enqueueStockJob(input: {
  workspaceId: string;
  channelAccountId: string;
  channelListingId: string;
  quantity: number;
  ledgerSeq: number;
  priority: number;
  kind?: "stock" | "delist";
  /** Why a delist was asked for, so the activity feed says the right thing. */
  reason?: "removed" | "ended_by_seller";
}): Promise<string> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired, ledger_seq, priority)
    values (${input.workspaceId}, ${input.channelAccountId}, ${input.channelListingId}, ${input.kind ?? "stock"},
            ${json(sql, { quantity: input.quantity, ...(input.reason ? { reason: input.reason } : {}) })}, ${input.ledgerSeq}, ${input.priority})
    on conflict (channel_listing_id, kind) where status = 'queued'
    do update set desired = excluded.desired, ledger_seq = excluded.ledger_seq,
                  priority = least(public.push_jobs.priority, excluded.priority), next_attempt_at = now()
    returning id`;
  const row = rows[0];
  if (!row) throw new Error("enqueueStockJob returned no row");
  return row.id;
}

/** Enqueue a listing_update job carrying the changed fields the connector will send. */
export async function enqueueListingUpdateJob(input: {
  workspaceId: string;
  channelAccountId: string;
  channelListingId: string;
  changes: Record<string, unknown>;
  quantity: number;
  ledgerSeq: number;
  /** Fields the seller set for this one listing in Mastore: sent even though the listing keeps them as its own. */
  explicit?: readonly string[];
}): Promise<string> {
  const sql = db();
  const desired = {
    quantity: input.quantity,
    changes: input.changes,
    ...(input.explicit?.length ? { explicit: input.explicit } : {}),
  };
  const rows = await sql<{ id: string }[]>`
    insert into public.push_jobs (workspace_id, channel_account_id, channel_listing_id, kind, desired, ledger_seq, priority)
    values (${input.workspaceId}, ${input.channelAccountId}, ${input.channelListingId}, 'listing_update',
            ${json(sql, desired)}, ${input.ledgerSeq}, 3)
    on conflict (channel_listing_id, kind) where status = 'queued'
    do update set desired = public.push_jobs.desired || excluded.desired, next_attempt_at = now()
    returning id`;
  const row = rows[0];
  if (!row) throw new Error("enqueueListingUpdateJob returned no row");
  return row.id;
}

export interface StoppedUpdate {
  id: string;
  kind: PushJobRow["kind"];
  channel: Channel;
  channel_account_id: string;
  channel_listing_id: string;
  listing_title: string | null;
  external_listing_id: string;
  product_id: string | null;
  product_title: string | null;
  desired: PushJobRow["desired"];
  last_error: unknown;
  finished_at: Date | null;
  created_at: Date;
}

/**
 * Updates that stopped and still matter: the newest dead job per listing and kind, with no later
 * update of the same kind that succeeded. Left out: an old failure a later update fixed (history),
 * a listing since ended or a product since removed (nothing to send), and a shop that lost its
 * sign-in or was disconnected (its own problem card says what to do; a reconnect resends them).
 */
/** The rule above, over push_jobs j, channel_accounts a, channel_listings l, skus s, products p. */
function stillMatters() {
  return db()`a.deleted_at is null and a.status in ('healthy', 'degraded', 'connecting')
    and l.status in ('active', 'error', 'pending', 'draft')
    and (l.sku_id is null or (s.deleted_at is null and p.deleted_at is null))`;
}

/**
 * Whether a stopped update can still be sent again (the rule above). False for a listing since ended,
 * a product since removed or a shop not connected: sending its old stock could put it back on sale.
 */
export async function canRetryStopped(workspaceId: string, jobId: string): Promise<boolean> {
  const rows = await db()`
    select 1 from public.push_jobs j
    join public.channel_accounts a on a.id = j.channel_account_id
    join public.channel_listings l on l.id = j.channel_listing_id
    left join public.skus s on s.id = l.sku_id
    left join public.products p on p.id = s.product_id
    where j.id = ${jobId} and j.workspace_id = ${workspaceId} and j.status = 'dead' and ${stillMatters()}`;
  return rows.length > 0;
}

export async function stoppedUpdates(workspaceId: string, limit = 100): Promise<StoppedUpdate[]> {
  return db()<StoppedUpdate[]>`
    select * from (
      select distinct on (j.channel_listing_id, j.kind)
             j.id, j.kind, a.channel, j.channel_account_id, j.channel_listing_id,
             l.title_snapshot as listing_title, l.external_listing_id,
             p.id as product_id, p.title as product_title,
             j.desired, j.last_error, j.finished_at, j.created_at
      from public.push_jobs j
      join public.channel_accounts a on a.id = j.channel_account_id
      join public.channel_listings l on l.id = j.channel_listing_id
      left join public.skus s on s.id = l.sku_id
      left join public.products p on p.id = s.product_id
      where j.workspace_id = ${workspaceId} and j.status = 'dead' and ${stillMatters()}
      order by j.channel_listing_id, j.kind, j.created_at desc
    ) d
    where not exists (
      select 1 from public.push_jobs n
      where n.channel_listing_id = d.channel_listing_id and n.kind = d.kind
        and n.status = 'succeeded' and n.created_at > d.created_at)
    order by d.created_at desc
    limit ${limit}`;
}

/**
 * Updates on their way: waiting, sending or being tried again, on shops Mastore is sending to (the
 * sweeper's rule). One held because sync is off or the shop needs reconnecting is not "on its way":
 * Recent updates shows it as On hold, with why.
 */
export async function countWaitingUpdates(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from public.push_jobs j
    join public.channel_accounts a on a.id = j.channel_account_id
    where j.workspace_id = ${workspaceId} and j.status in ('queued', 'running', 'failed')
      and (a.sync_enabled or j.kind not in ('stock', 'relist'))
      and a.deleted_at is null and a.status in ('healthy', 'degraded', 'connecting')
      and not exists (select 1 from public.workspaces sw where sw.id = a.workspace_id and sw.settings ? 'sync_stopped_at')`;
  return rows[0]?.n ?? 0;
}

/** How many updates need the seller, for the dashboard. Same rule as stoppedUpdates. */
export async function countStoppedUpdates(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from (
      select distinct on (j.channel_listing_id, j.kind) j.channel_listing_id, j.kind, j.created_at
      from public.push_jobs j
      join public.channel_accounts a on a.id = j.channel_account_id
      join public.channel_listings l on l.id = j.channel_listing_id
      left join public.skus s on s.id = l.sku_id
      left join public.products p on p.id = s.product_id
      where j.workspace_id = ${workspaceId} and j.status = 'dead' and ${stillMatters()}
      order by j.channel_listing_id, j.kind, j.created_at desc
    ) d
    where not exists (
      select 1 from public.push_jobs n
      where n.channel_listing_id = d.channel_listing_id and n.kind = d.kind
        and n.status = 'succeeded' and n.created_at > d.created_at)`;
  return rows[0]?.n ?? 0;
}

/** What a finished job was, for usage counts: whose it was and what it asked the marketplace to do. */
export async function pushJobFacts(id: string): Promise<{ workspace_id: string; kind: string } | null> {
  const rows = await db()<{ workspace_id: string; kind: string }[]>`
    select workspace_id, kind from public.push_jobs where id = ${id}`;
  return rows[0] ?? null;
}
