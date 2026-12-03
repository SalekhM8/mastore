import type { BillingStatus } from "@/domain/billing";
import type { PlanId } from "@/domain/plans";
import { db } from "./client";

/** Service connection only: reads owner email addresses, which never leave the job that sends. */

export interface LifecycleRow {
  id: string;
  name: string;
  created_at: Date;
  trial_ends_at: Date | null;
  billing_status: BillingStatus;
  stripe_subscription_id: string | null;
  exempt: boolean;
  plan: PlanId;
  owner_email: string | null;
  connected: number;
  sent: string[];
  past_due_since: string | null;
  card_first: boolean;
}

/**
 * Workspaces that could be due an email: in or near their trial, or paying. Billing-exempt
 * (founder and test) workspaces are skipped.
 */
export async function lifecycleCandidates(now: Date): Promise<LifecycleRow[]> {
  const since = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  return db()<LifecycleRow[]>`
    select w.id, w.name, w.created_at, w.trial_ends_at, w.billing_status, w.stripe_subscription_id,
           coalesce((w.feature_flags->>'billing_exempt')::boolean, false) as exempt,
           w.plan,
           (select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1) as owner_email,
           (select count(*)::int from public.channel_accounts a
             where a.workspace_id = w.id and a.deleted_at is null and a.status = 'healthy') as connected,
           coalesce((select array_agg(e.kind) from public.email_sends e where e.workspace_id = w.id), '{}') as sent,
           w.settings->>'billing_past_due_since' as past_due_since,
           coalesce((w.settings->>'card_first')::boolean, false) as card_first
    from public.workspaces w
    where w.deleted_at is null
      and coalesce((w.feature_flags->>'billing_exempt')::boolean, false) = false
      and (w.created_at >= ${since} or w.trial_ends_at >= ${since} or w.stripe_subscription_id is not null)`;
}

/** Marks an email as sent before sending, so two runs can never both send it. False if already claimed. */
export async function claimEmail(workspaceId: string, kind: string): Promise<boolean> {
  const rows = await db()<{ kind: string }[]>`
    insert into public.email_sends (workspace_id, kind) values (${workspaceId}, ${kind})
    on conflict do nothing returning kind`;
  return rows.length > 0;
}

/** Undo a claim when the send failed, so the next run tries again. */
export async function releaseEmail(workspaceId: string, kind: string): Promise<void> {
  await db()`delete from public.email_sends where workspace_id = ${workspaceId} and kind = ${kind}`;
}

/** Stores a one-click survey answer. A second click on another answer replaces the first. */
export async function recordFeedback(input: {
  workspaceId: string;
  question: "disappointment" | "exit";
  askedAt: "trial_day_10" | "paid_day_30" | "trial_ended";
  answer: string;
  userId: string | null;
}): Promise<void> {
  await db()`
    insert into public.feedback_answers (workspace_id, user_id, question, answer, asked_at)
    values (${input.workspaceId}, ${input.userId}, ${input.question}, ${input.answer}, ${input.askedAt})
    on conflict (workspace_id, question, asked_at)
    do update set answer = excluded.answer, user_id = coalesce(excluded.user_id, feedback_answers.user_id), created_at = now()`;
}
