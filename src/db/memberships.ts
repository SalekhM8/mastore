import type { BillingColumns } from "@/domain/billing";
import { db } from "./client";

export interface MembershipRow extends BillingColumns {
  id: string;
  name: string;
  slug: string;
  settings: Record<string, unknown> | null;
  role: string;
}

/**
 * Every workspace a user belongs to, with their role in each, oldest first. Service connection: the
 * user id must come from a verified session (currentUser), and the join on workspace_members limits
 * the rows to that user's own memberships, exactly what RLS allows them through the API. Direct
 * rather than through the Supabase API because every app page starts here, and the API adds about
 * 70 ms a call.
 */
export async function membershipsForUser(userId: string): Promise<MembershipRow[]> {
  return db()<MembershipRow[]>`
    select w.id, w.name, w.slug, w.settings, w.billing_status, w.stripe_subscription_id, w.trial_ends_at,
           w.feature_flags, w.plan, w.billing_interval, m.role
    from public.workspaces w
    join public.workspace_members m on m.workspace_id = w.id
    where m.user_id = ${userId} and w.deleted_at is null
    order by w.created_at
    limit 50`;
}
