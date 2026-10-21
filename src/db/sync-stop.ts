import type { BillingColumns } from "@/domain/billing";
import { db, json } from "./client";

/**
 * Sync stops for a workspace locked for billing longer than SYNC_STOP_DAYS. The state lives in
 * workspaces.settings: billing_locked_since (the countdown) and sync_stopped_at (sync is off). Every
 * job that reads from or writes to a marketplace skips a workspace with sync_stopped_at set.
 * Service connection only: reads the owner's email, which never leaves the job that sends.
 */

export interface SyncStopRow extends BillingColumns {
  id: string;
  name: string;
  settings: Record<string, unknown> | null;
  owner_email: string | null;
}

export async function syncStopCandidates(): Promise<SyncStopRow[]> {
  return db()<SyncStopRow[]>`
    select w.id, w.name, w.settings, w.billing_status, w.stripe_subscription_id, w.trial_ends_at, w.feature_flags,
           w.plan, w.billing_interval,
           (select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1) as owner_email
    from public.workspaces w
    where w.deleted_at is null and coalesce((w.feature_flags->>'billing_exempt')::boolean, false) = false`;
}

export async function startSyncStopCountdown(workspaceId: string, now: Date): Promise<void> {
  const sql = db();
  await sql`update public.workspaces set settings = settings || ${json(sql, { billing_locked_since: now.toISOString() })}
    where id = ${workspaceId}`;
}

export async function stopSync(workspaceId: string, now: Date): Promise<void> {
  const sql = db();
  await sql`update public.workspaces set settings = settings || ${json(sql, { sync_stopped_at: now.toISOString() })}
    where id = ${workspaceId}`;
}

export async function resumeSync(workspaceId: string): Promise<void> {
  await db()`update public.workspaces set settings = settings - 'billing_locked_since' - 'sync_stopped_at'
    where id = ${workspaceId}`;
}

export async function syncStopped(workspaceId: string): Promise<boolean> {
  const rows = await db()<{ stopped: boolean }[]>`
    select coalesce(settings ? 'sync_stopped_at', false) as stopped from public.workspaces where id = ${workspaceId}`;
  return rows[0]?.stopped ?? false;
}
