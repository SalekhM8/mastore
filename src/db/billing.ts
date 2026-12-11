import { type BillingState, type BillingStatus, billingState } from "@/domain/billing";
import type { Interval, PlanId } from "@/domain/plans";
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
  plan: PlanId;
  billing_interval: Interval | null;
}

export function toState(row: WorkspaceBillingRow): BillingState {
  return billingState(row);
}

export async function getWorkspaceBilling(id: string): Promise<WorkspaceBillingRow | null> {
  const rows = await db()<WorkspaceBillingRow[]>`
    select id, name, stripe_customer_id, stripe_subscription_id, billing_status, trial_ends_at, feature_flags, settings,
           plan, billing_interval
    from public.workspaces where id = ${id} and deleted_at is null`;
  return rows[0] ?? null;
}

export async function findWorkspaceByCustomer(customerId: string): Promise<WorkspaceBillingRow | null> {
  const rows = await db()<WorkspaceBillingRow[]>`
    select id, name, stripe_customer_id, stripe_subscription_id, billing_status, trial_ends_at, feature_flags, settings,
           plan, billing_interval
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
  /** Present when the event carried a recognised Mastore price. */
  plan?: { plan: PlanId; interval: Interval } | null;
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
        plan = coalesce(${input.plan?.plan ?? null}, plan),
        billing_interval = coalesce(${input.plan?.interval ?? null}, billing_interval),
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

/**
 * Subscribed workspaces whose trial ended in the last 3 days and whose chosen plan has not been
 * applied since: the hourly backstop for the webhook that normally does it when the trial ends.
 */
export async function trialsEndedUnapplied(now: Date): Promise<{ id: string }[]> {
  const since = new Date(now.getTime() - 3 * 86_400_000);
  return db()<{ id: string }[]>`
    select id from public.workspaces
    where deleted_at is null and stripe_subscription_id is not null
      and trial_ends_at <= ${now} and trial_ends_at > ${since}
      and not coalesce((settings->>'trial_plan_applied_at')::timestamptz >= trial_ends_at, false)`;
}

/**
 * Card first: from now on this workspace starts its trial by adding a card on Billing
 * (domain/billing.ts cardFirstPending). Settings must stay a JSON object: pass json(), never a
 * JSON.stringify(...) string cast to ::jsonb, which postgres.js stores as a string and `||` then
 * turns settings into an array (the 22 Nov to 3 Dec bug).
 */
export async function markCardFirst(workspaceId: string): Promise<void> {
  const sql = db();
  await sql`update public.workspaces set settings = settings || ${json(sql, { card_first: true })}
    where id = ${workspaceId}`;
}

export async function markTrialPlanApplied(workspaceId: string, now: Date): Promise<void> {
  const sql = db();
  await sql`update public.workspaces set settings = settings || ${json(sql, { trial_plan_applied_at: now.toISOString() })}
    where id = ${workspaceId}`;
}
