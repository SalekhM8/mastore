import { redirect } from "next/navigation";
import { access, type BillingState } from "@/domain/billing";
import { billingConfigured } from "./stripe";
import { currentUser, supabaseServer } from "./supabase/server";

export interface WorkspaceContext {
  userId: string;
  email: string | null;
  workspace: { id: string; name: string; slug: string };
  billing: BillingState;
}

interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  billing_status: BillingState["status"];
  stripe_subscription_id: string | null;
  trial_ends_at: string | null;
  feature_flags: Record<string, unknown> | null;
  settings: Record<string, unknown> | null;
}

/**
 * The signed-in user and their first workspace. Redirects to sign-in or onboarding when
 * either is missing. Every page under /app starts here.
 *
 * With Stripe configured, a workspace without a card after its trial, or with an unpaid or
 * cancelled subscription, is sent to the Billing page. The Billing page itself passes `gate: false`.
 */
export async function requireWorkspace(opts: { gate?: boolean } = {}): Promise<WorkspaceContext> {
  const user = await currentUser();
  if (!user) redirect("/login");
  const supabase = await supabaseServer();
  const { data } = await supabase
    .from("workspaces")
    .select("id, name, slug, billing_status, stripe_subscription_id, trial_ends_at, feature_flags, settings")
    .order("created_at")
    .limit(1);
  const row = data?.[0] as WorkspaceRow | undefined;
  if (!row) redirect("/app/onboarding");
  const billing: BillingState = {
    status: row.billing_status,
    subscriptionId: row.stripe_subscription_id,
    trialEndsAt: row.trial_ends_at,
    exempt: row.feature_flags?.billing_exempt === true,
  };
  if (opts.gate !== false && billingConfigured()) {
    const since = row.settings?.billing_past_due_since;
    const a = access(billing, new Date(), typeof since === "string" ? new Date(since) : null);
    if (a.kind === "locked") redirect("/app/billing?locked=1");
  }
  return {
    userId: user.id,
    email: user.email ?? null,
    workspace: { id: row.id, name: row.name, slug: row.slug },
    billing,
  };
}
