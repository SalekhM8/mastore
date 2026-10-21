import { getWorkspaceBilling, toState } from "@/db/billing";
import { db } from "@/db/client";
import { logActivity } from "@/db/ops";
import { currentPlan } from "@/domain/billing";
import { hasFeature, PLANS, type PlanId, seatCuts } from "@/domain/plans";
import { renderMemberRemoved } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { withContext } from "@/lib/log";
import { revokeAllConnectorTokens } from "@/lib/mcp/session";

/**
 * Makes a workspace match its plan after a change: assistants signed out when the plan has none,
 * members beyond the plan's seats removed, newest first, then open invites beyond what is left
 * cancelled. The owner is never removed. Each removed member is emailed once (the delete returns
 * only rows it removed, so a repeat call finds nobody). Sellers are warned before they confirm a
 * downgrade (domain/plans.ts downgradeLosses, with the same seatCuts rule).
 */
export async function enforcePlan(workspaceId: string, plan: PlanId): Promise<void> {
  const sql = db();
  // Bumping the token generation is cheap and safe to repeat: it only voids tokens that exist.
  if (!hasFeature(plan, "assistants")) await revokeAllConnectorTokens(workspaceId);
  const seats = PLANS[plan].seats;
  const [members, invites, owners] = await Promise.all([
    sql<{ user_id: string }[]>`
      select user_id from public.workspace_members
      where workspace_id = ${workspaceId} and role <> 'owner' order by created_at desc`,
    sql<{ id: string }[]>`
      select id from public.workspace_invites
      where workspace_id = ${workspaceId} and accepted_at is null and revoked_at is null and expires_at > now()
      order by created_at desc`,
    sql<{ n: number }[]>`
      select count(*)::int as n from public.workspace_members where workspace_id = ${workspaceId} and role = 'owner'`,
  ]);
  const cut = seatCuts({ seats, owners: owners[0]?.n ?? 1, members, invites });
  const removedIds = cut.removed.map((m) => m.user_id);
  const removed =
    removedIds.length === 0
      ? []
      : await sql<{ email: string | null }[]>`
          with gone as (
            delete from public.workspace_members m
            where m.workspace_id = ${workspaceId} and m.role <> 'owner' and m.user_id in ${sql(removedIds)}
            returning m.user_id)
          select u.email from gone join auth.users u on u.id = gone.user_id`;
  const inviteIds = cut.invitesCancelled.map((i) => i.id);
  if (inviteIds.length > 0) {
    await sql`
      update public.workspace_invites set revoked_at = now()
      where workspace_id = ${workspaceId} and id in ${sql(inviteIds)} and accepted_at is null and revoked_at is null`;
  }
  if (removed.length > 0) {
    await logActivity({
      workspaceId,
      level: "warn",
      message: `${removed.length} team member${removed.length === 1 ? "" : "s"} removed: the ${PLANS[plan].name} plan includes ${seats} login${seats === 1 ? "" : "s"}.`,
    });
    const [ws] = await sql<{ name: string }[]>`select name from public.workspaces where id = ${workspaceId}`;
    const msg = renderMemberRemoved({ workspaceName: ws?.name ?? "A workspace", planName: PLANS[plan].name });
    for (const r of removed) {
      if (!r.email) continue;
      const res = await sendEmail({ to: r.email, ...msg });
      if (!res.ok) {
        withContext({ workspaceId, channel: "email" }).warn({ reason: res.reason }, "member removed email not sent");
      }
    }
  }
  if (inviteIds.length > 0) {
    await logActivity({
      workspaceId,
      level: "warn",
      message: `${inviteIds.length} open invite${inviteIds.length === 1 ? "" : "s"} cancelled: the ${PLANS[plan].name} plan includes ${seats} login${seats === 1 ? "" : "s"}.`,
    });
  }
}

/**
 * Enforces whatever plan decides access now (domain/billing.ts currentPlan): during a trial that is
 * Growth even if a smaller plan was chosen, so trial features stay until the trial ends.
 * Returns the plan enforced, or null for a workspace that no longer exists.
 */
export async function enforceCurrentPlan(workspaceId: string, now = new Date()): Promise<PlanId | null> {
  const row = await getWorkspaceBilling(workspaceId);
  if (!row) return null;
  const plan = currentPlan(toState(row), now);
  await enforcePlan(workspaceId, plan);
  return plan;
}
