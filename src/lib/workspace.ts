import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { accessFor, BILLING_COLUMNS, type BillingColumns, type BillingState, billingState } from "@/domain/billing";
import { billingConfigured } from "./stripe";
import { currentUser, supabaseServer } from "./supabase/server";

export interface WorkspaceContext {
  userId: string;
  email: string | null;
  workspace: { id: string; name: string; slug: string };
  billing: BillingState;
  /**
   * Owners manage billing, the team, connecting, reconnecting and disconnecting marketplaces, pausing
   * sync, AI assistants and closing the workspace. Members do everything else.
   */
  role: "owner" | "member";
}

/** The workspace a member of several last chose (Team page switcher). Not personal data. */
export const WORKSPACE_COOKIE = "mastore_ws";

interface WorkspaceRow extends BillingColumns {
  id: string;
  name: string;
  slug: string;
  settings: Record<string, unknown> | null;
}

interface MembershipRow extends WorkspaceRow {
  /** The signed-in user's role here: the embedded membership row, filtered to them. */
  workspace_members: { role: string }[];
}

/**
 * Every workspace the signed-in user belongs to, with their role in each, in one round trip and once
 * per request: the layout, the page and the plan banner all ask, and pay once (React cache).
 *
 * A failed lookup is never "no workspace": on 9 Oct a request right after sign-in got a 401 from
 * PostgREST (a stale session cookie raced the fresh one) and the seller was sent to onboarding with
 * a workspace already in place. A failure is retried once, then thrown to the error page.
 */
const memberships = cache(async (): Promise<(WorkspaceRow & { role: "owner" | "member" })[]> => {
  const user = await currentUser();
  if (!user) return [];
  const supabase = await supabaseServer();
  // RLS returns only workspaces the user belongs to; the inner join keeps the user's own membership.
  const query = () =>
    supabase
      .from("workspaces")
      .select(`id, name, slug, settings, ${BILLING_COLUMNS}, workspace_members!inner(role)`)
      .eq("workspace_members.user_id", user.id)
      .is("deleted_at", null)
      .order("created_at")
      .limit(50);
  let { data, error } = await query();
  if (error) ({ data, error } = await query());
  if (error) throw new Error(`Workspace lookup failed (${error.code ?? "unknown"})`);
  return ((data ?? []) as unknown as MembershipRow[]).map(({ workspace_members, ...w }) => ({
    ...w,
    // A missing role never makes anyone owner.
    role: workspace_members[0]?.role === "owner" ? ("owner" as const) : ("member" as const),
  }));
});

/**
 * The user's current workspace: the one chosen in the switcher if they are still a member of it,
 * else their first. Null only when the lookup succeeded and found none.
 */
export const firstWorkspace = cache(async (): Promise<(WorkspaceRow & { role: "owner" | "member" }) | null> => {
  const rows = await memberships();
  // A stale or forged cookie names a workspace that is not in the list, so it finds nothing.
  const chosen = (await cookies()).get(WORKSPACE_COOKIE)?.value ?? null;
  return rows.find((r) => r.id === chosen) ?? rows[0] ?? null;
});

/** Every workspace the signed-in user belongs to, for the switcher. */
export async function myWorkspaces(): Promise<{ id: string; name: string }[]> {
  return (await memberships()).map((w) => ({ id: w.id, name: w.name }));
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
  const row = await firstWorkspace();
  if (!row) redirect("/app/onboarding");
  const billing = billingState(row);
  if (opts.gate !== false && billingConfigured()) {
    const a = accessFor(billing, new Date(), row.settings);
    if (a.kind === "locked") redirect("/app/billing?locked=1");
  }
  return {
    userId: user.id,
    email: user.email ?? null,
    workspace: { id: row.id, name: row.name, slug: row.slug },
    billing,
    role: row.role,
  };
}

/** Sends members away from owner-only pages and actions. */
export async function requireOwner(opts: { gate?: boolean } = {}): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(opts);
  if (ctx.role !== "owner") redirect("/app?error=Only+the+workspace+owner+can+do+that.");
  return ctx;
}
