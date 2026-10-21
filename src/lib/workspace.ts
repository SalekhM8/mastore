import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { access, BILLING_COLUMNS, type BillingColumns, type BillingState, billingState } from "@/domain/billing";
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

/**
 * The user's current workspace: the one chosen in the switcher if they are still a member of it,
 * else their first. Null only when the lookup succeeded and found none.
 *
 * A failed lookup is never "no workspace": on 9 Oct a request right after sign-in got a 401 from
 * PostgREST (a stale session cookie raced the fresh one) and the seller was sent to onboarding with
 * a workspace already in place. A failure is retried once, then thrown to the error page.
 */
export async function firstWorkspace(): Promise<WorkspaceRow | null> {
  const supabase = await supabaseServer();
  const chosen = (await cookies()).get(WORKSPACE_COOKIE)?.value ?? null;
  // RLS returns only workspaces the user belongs to, so a stale or forged cookie finds nothing.
  const query = () =>
    supabase
      .from("workspaces")
      .select(`id, name, slug, settings, ${BILLING_COLUMNS}`)
      .is("deleted_at", null)
      .order("created_at")
      .limit(50);
  let { data, error } = await query();
  if (error) ({ data, error } = await query());
  if (error) throw new Error(`Workspace lookup failed (${error.code ?? "unknown"})`);
  const rows = (data ?? []) as WorkspaceRow[];
  return rows.find((r) => r.id === chosen) ?? rows[0] ?? null;
}

/** Every workspace the signed-in user belongs to, for the switcher. */
export async function myWorkspaces(): Promise<{ id: string; name: string }[]> {
  const supabase = await supabaseServer();
  const { data } = await supabase.from("workspaces").select("id, name").is("deleted_at", null).order("created_at");
  return (data ?? []) as { id: string; name: string }[];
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
    const since = row.settings?.billing_past_due_since;
    const a = access(billing, new Date(), typeof since === "string" ? new Date(since) : null);
    if (a.kind === "locked") redirect("/app/billing?locked=1");
  }
  const supabase = await supabaseServer();
  const roleQuery = () =>
    supabase.from("workspace_members").select("role").eq("workspace_id", row.id).eq("user_id", user.id).maybeSingle();
  // Same race as firstWorkspace: retry once, then fail. A lookup that fails never makes anyone owner.
  let { data: member, error } = await roleQuery();
  if (error) ({ data: member, error } = await roleQuery());
  if (error) throw new Error(`Role lookup failed (${error.code ?? "unknown"})`);
  return {
    userId: user.id,
    email: user.email ?? null,
    workspace: { id: row.id, name: row.name, slug: row.slug },
    billing,
    role: member?.role === "owner" ? "owner" : "member",
  };
}

/** Sends members away from owner-only pages and actions. */
export async function requireOwner(opts: { gate?: boolean } = {}): Promise<WorkspaceContext> {
  const ctx = await requireWorkspace(opts);
  if (ctx.role !== "owner") redirect("/app?error=Only+the+workspace+owner+can+do+that.");
  return ctx;
}
