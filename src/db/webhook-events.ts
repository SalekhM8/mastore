import { createHash } from "node:crypto";
import { db, json } from "./client";

export interface WebhookEventRow {
  id: string;
  channel: string;
  external_event_id: string;
  workspace_id: string | null;
  channel_account_id: string | null;
  topic: string | null;
  headers: Record<string, string>;
  body: string;
  payload_hash: string;
  status: "received" | "verified" | "rejected" | "processed" | "unmatched" | "failed";
  received_at: Date;
}

/** Insert a receipt. Returns the new id, or null when this (channel, external id) was already received. */
export async function insertWebhookReceipt(input: {
  channel: string;
  externalEventId: string;
  headers: Record<string, string>;
  body: string;
  sourceIp?: string | null;
  topic?: string | null;
}): Promise<string | null> {
  const sql = db();
  const hash = createHash("sha256").update(input.body).digest("hex");
  const rows = await sql<{ id: string }[]>`
    insert into public.webhook_events (channel, external_event_id, headers, body, payload_hash, source_ip, topic)
    values (${input.channel}, ${input.externalEventId}, ${json(sql, input.headers)}, ${input.body}, ${hash}, ${input.sourceIp ?? null}, ${input.topic ?? null})
    on conflict (channel, external_event_id) do nothing
    returning id`;
  return rows[0]?.id ?? null;
}

export async function getWebhookReceipt(id: string): Promise<WebhookEventRow | null> {
  const rows = await db()<WebhookEventRow[]>`select * from public.webhook_events where id = ${id}`;
  return rows[0] ?? null;
}

export async function updateWebhookReceipt(
  id: string,
  patch: {
    status: WebhookEventRow["status"];
    workspaceId?: string | null;
    channelAccountId?: string | null;
    topic?: string | null;
    error?: unknown;
  },
): Promise<void> {
  const sql = db();
  await sql`
    update public.webhook_events
    set status = ${patch.status},
        workspace_id = coalesce(${patch.workspaceId ?? null}, workspace_id),
        channel_account_id = coalesce(${patch.channelAccountId ?? null}, channel_account_id),
        topic = coalesce(${patch.topic ?? null}, topic),
        error = ${patch.error === undefined ? null : json(sql, patch.error as never)},
        processed_at = case when ${patch.status} in ('processed','rejected','unmatched','failed') then now() else processed_at end
    where id = ${id}`;
}

/** Tries at processing one receipt before the runner gives up on it and marks it failed. */
export const WEBHOOK_MAX_ATTEMPTS = 5;

/**
 * Receipts the runner should process: never picked up (the send after the ack was lost, or the
 * runner was away), or picked up and left part-way. Not ones being processed right now (a minute's
 * grace) and not ones set aside until later. Oldest first, so order notifications apply in order.
 */
export async function dueWebhookReceipts(limit = 100): Promise<{ id: string; channel: string }[]> {
  return db()<{ id: string; channel: string }[]>`
    select id, channel from public.webhook_events
    where (status = 'received' or (status = 'verified' and received_at < now() - interval '15 minutes'))
      and received_at < now() - interval '1 minute'
      and received_at > now() - interval '7 days'
      and (retry_after is null or retry_after <= now())
    order by received_at
    limit ${limit}`;
}

/** Counts a try at processing a receipt. Returns the attempt number. */
export async function countWebhookAttempt(id: string): Promise<number> {
  const rows = await db()<{ process_attempts: number }[]>`
    update public.webhook_events set process_attempts = process_attempts + 1
    where id = ${id} returning process_attempts`;
  return rows[0]?.process_attempts ?? 0;
}

/** Leaves a waiting receipt (kill switch, sync stopped) alone for a while; a wait isn't a failed try. */
export async function deferWebhookReceipt(id: string, ms: number): Promise<void> {
  await db()`
    update public.webhook_events
    set retry_after = now() + make_interval(secs => ${ms / 1000}),
        process_attempts = greatest(process_attempts - 1, 0)
    where id = ${id}`;
}

/** A receipt left part-way (status verified) goes back to received so it is processed in full again. */
export async function reopenWebhookReceipt(id: string): Promise<void> {
  await db()`update public.webhook_events set status = 'received' where id = ${id} and status = 'verified'`;
}

/**
 * Drops a receipt outright. Used for eBay's account-deletion notices about people who never used
 * Mastore: eBay sends every app one for every deleted eBay account (about 1,800 a day), and keeping
 * them would hold personal data about strangers for no purpose.
 */
export async function deleteWebhookReceipt(id: string): Promise<void> {
  await db()`delete from public.webhook_events where id = ${id}`;
}

/** Days a raw webhook body is kept for troubleshooting before it is deleted. */
export const WEBHOOK_RETENTION_DAYS = 30;

/**
 * Deletes webhook receipts older than the retention window, in batches so the table is never locked
 * for long. Order notifications can carry buyer details; nothing needs the raw body after 30 days.
 */
export async function purgeOldWebhookReceipts(now = new Date(), batch = 5000): Promise<number> {
  const before = new Date(now.getTime() - WEBHOOK_RETENTION_DAYS * 86_400_000);
  let total = 0;
  for (;;) {
    const rows = await db()`
      delete from public.webhook_events
      where id in (select id from public.webhook_events where received_at < ${before} limit ${batch})
      returning id`;
    total += rows.length;
    if (rows.length < batch) return total;
  }
}
