import { db } from "@/db/client";
import { logActivity } from "@/db/ops";
import { hasFeature, PLANS, type PlanId } from "@/domain/plans";
import { revokeAllConnectorTokens } from "@/lib/mcp/session";

/**
 * Makes a workspace match its plan after a change: assistants signed out when the plan has none,
 * and members beyond the plan's seats removed, newest first. The owner is never removed.
 * Sellers are warned before they confirm a downgrade (domain/plans.ts downgradeLosses).
 */
export async function enforcePlan(workspaceId: string, plan: PlanId): Promise<void> {
  const sql = db();
  // Bumping the token generation is cheap and safe to repeat: it only voids tokens that exist.
  if (!hasFeature(plan, "assistants")) await revokeAllConnectorTokens(workspaceId);
  const seats = PLANS[plan].seats;
  const removed = await sql<{ user_id: string }[]>`
    delete from public.workspace_members m
    where m.workspace_id = ${workspaceId} and m.role <> 'owner'
      and m.user_id in (
        select user_id from public.workspace_members
        where workspace_id = ${workspaceId} and role <> 'owner'
        order by created_at desc
        offset greatest(0, ${seats} - (select count(*) from public.workspace_members where workspace_id = ${workspaceId} and role = 'owner'))
      )
    returning m.user_id`;
  if (removed.length > 0) {
    await logActivity({
      workspaceId,
      level: "warn",
      message: `${removed.length} team member${removed.length === 1 ? "" : "s"} removed: the ${PLANS[plan].name} plan includes ${seats} login${seats === 1 ? "" : "s"}.`,
    });
  }
}
