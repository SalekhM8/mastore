import type { BillingState, BillingStatus } from "@/domain/billing";
import { db, json } from "./client";

/** Billing columns on workspaces, plus the stripe_events ledger. Service-role access only. */

export interface WorkspaceBillingRow {
  id: string;
  name: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  billing_status: BillingStatus;
  trial_ends_at: Date | null;
  feature_flags: Record<string, unknown>;
  settings: Record<string, unknown>;
}

export function toState(row: WorkspaceBillingRow): BillingState {
  return {
    status: row.billing_status,
    subscriptionId: row.stripe_subscription_id,
    trialEndsAt: row.trial_ends_at ? row.trial_ends_at.toISOString() : null,
    exempt: row.feature_flags.billing_exempt === true,
  };
}

export async function getWorkspaceBilling(id: string): Promise<WorkspaceBillingRow | null> {
  const rows = await db()<WorkspaceBillingRow[]>`
    select id, name, stripe_customer_id, stripe_subscription_id, billing_status, trial_ends_at, feature_flags, settings
    from public.workspaces where id = ${id} and deleted_at is null`;
  return rows[0] ?? null;
}

export async function findWorkspaceByCustomer(customerId: string): Promise<WorkspaceBillingRow | null> {
  const rows = await db()<WorkspaceBillingRow[]>`
    select id, name, stripe_customer_id, stripe_subscription_id, billing_status, trial_ends_at, feature_flags, settings
    from public.workspaces where stripe_customer_id = ${customerId} and deleted_at is null`;
  return rows[0] ?? null;
}

export async function setStripeCustomer(workspaceId: string, customerId: string): Promise<void> {
  await db()`update public.workspaces set stripe_customer_id = ${customerId} where id = ${workspaceId} and stripe_customer_id is null`;
}

/** What Stripe says the subscription is now. `pastDueSince` is kept in settings for the grace window. */
export async function applySubscription(input: {
  workspaceId: string;
  subscriptionId: string | null;
  status: BillingStatus;
  trialEndsAt: string | null;
  now: Date;
}): Promise<void> {
  const sql = db();
  const pastDue =
    input.status === "past_due"
      ? { billing_past_due_since: input.now.toISOString() }
      : { billing_past_due_since: null };
  await sql`
    update public.workspaces
    set stripe_subscription_id = ${input.subscriptionId},
        billing_status = ${input.status},
        trial_ends_at = coalesce(${input.trialEndsAt}::timestamptz, trial_ends_at),
        settings = (case when billing_status = 'past_due' and ${input.status} = 'past_due' then settings else settings || ${json(sql, pastDue)} end)
    where id = ${input.workspaceId}`;
}

/** Stripe's event id is the primary key. Returns false when the event was seen before. */
export async function recordStripeEvent(id: string, type: string, payload: unknown): Promise<boolean> {
  const sql = db();
  const rows = await sql<{ id: string }[]>`
    insert into public.stripe_events (id, type, payload) values (${id}, ${type}, ${json(sql, payload)})
    on conflict (id) do nothing returning id`;
  return rows.length > 0;
}

export async function markStripeEventProcessed(id: string): Promise<void> {
  await db()`update public.stripe_events set processed_at = now() where id = ${id}`;
}
