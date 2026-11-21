import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { theOwner } from "@/contract/app-v1";
import { type MembershipRow, membershipsForUser } from "@/db/memberships";
import { ownerEmail } from "@/db/ops";
import { accessFor, type BillingColumns, type BillingState, billingState } from "@/domain/billing";
import { billingConfigured } from "./stripe";
import { currentUser } from "./supabase/server";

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
 * Every workspace the signed-in user belongs to, with their role in each, in one round trip and once
 * per request: the layout, the page and the plan banner all ask, and pay once (React cache).
 *
 * A failed lookup is never "no workspace": on 9 Oct a failed lookup right after sign-in sent a seller
 * to onboarding with a workspace already in place. A failure is retried once, then thrown to the
 * error page.
 */
const memberships = cache(async (): Promise<(WorkspaceRow & { role: "owner" | "member" })[]> => {
  const user = await currentUser();
  if (!user) return [];
  let rows: MembershipRow[];
  try {
    rows = await membershipsForUser(user.id);
  } catch {
    rows = await membershipsForUser(user.id);
  }
  return rows.map(({ role, ...w }) => ({
    ...w,
    trial_ends_at: w.trial_ends_at instanceof Date ? w.trial_ends_at.toISOString() : w.trial_ends_at,
    // A missing role never makes anyone owner.
    role: role === "owner" ? ("owner" as const) : ("member" as const),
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
 * With Stripe configured, a workspace without a card after its trial, a new workspace that has not
 * added its card yet (card first), or one with an unpaid or cancelled subscription, is sent to the
 * Billing page. The Billing page itself passes `gate: false`.
 */
export async function requireWorkspace(opts: { gate?: boolean } = {}): Promise<WorkspaceContext> {
  const user = await currentUser();
  if (!user) redirect("/login");
  const row = await firstWorkspace();
  if (!row) redirect("/app/onboarding");
  const billing = billingState(row);
  if (opts.gate !== false && billingConfigured()) {
    const a = accessFor(billing, new Date(), row.settings);
    // A new workspace starts its trial by adding a card: the Billing page is its first step.
    if (a.kind === "locked") redirect(a.reason === "card_first" ? "/app/billing?start=1" : "/app/billing?locked=1");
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

/** Who a member should ask for owner-only things, named when known ("the workspace owner, sam@…,"). */
export const ownerToAsk = cache(
  async (workspaceId: string): Promise<string> => theOwner((await ownerEmail(workspaceId))?.email),
);
