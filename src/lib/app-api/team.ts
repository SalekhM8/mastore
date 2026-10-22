import type { AccountResponse, TeamResponse } from "@/contract/app-v1";
import { getWorkspaceBilling } from "@/db/billing";
import { listMembers, listOpenInvites, ownerEmail } from "@/db/team";
import { CLOSURE_DAYS, closureDeletesAt, closureRequestedAt } from "@/domain/account";
import { currentPlan, ukDate } from "@/domain/billing";
import { hasFeature, PLANS } from "@/domain/plans";
import type { AppContext } from "./context";

function day(d: Date): string {
  return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
}

/** Team, as the web shows it, with seats as plain counts and no plan named. */
export async function teamFor(ctx: AppContext): Promise<TeamResponse> {
  const owner = ctx.role === "owner";
  const plan = currentPlan(ctx.billing);
  const canInvite = hasFeature(plan, "team");
  const [members, invites] = await Promise.all([
    listMembers(ctx.workspace.id),
    owner ? listOpenInvites(ctx.workspace.id) : Promise.resolve([]),
  ]);
  return {
    isOwner: owner,
    workspaceName: ctx.workspace.name,
    canInvite,
    seats: canInvite ? { used: members.length + invites.length, total: PLANS[plan].seats } : null,
    members: members.map((m) => ({
      userId: m.user_id,
      email: m.email ?? null,
      owner: m.role === "owner",
      you: m.user_id === ctx.userId,
    })),
    invites: invites.map((i) => ({ id: i.id, email: i.email, invited: day(i.created_at), until: day(i.expires_at) })),
  };
}

export async function accountFor(ctx: AppContext): Promise<AccountResponse> {
  const owner = ctx.role === "owner";
  const settings = (await getWorkspaceBilling(ctx.workspace.id))?.settings ?? {};
  const requested = closureRequestedAt(settings);
  return {
    email: ctx.email,
    workspaceName: ctx.workspace.name,
    isOwner: owner,
    weeklyEmail: settings.weekly_email !== false,
    closesOn: requested ? ukDate(closureDeletesAt(requested)) : null,
    closureDays: CLOSURE_DAYS,
    ownerEmail: owner ? null : await ownerEmail(ctx.workspace.id),
  };
}

export function ownerOfCtx(ctx: AppContext) {
  return { workspaceId: ctx.workspace.id, workspaceName: ctx.workspace.name, userId: ctx.userId, email: ctx.email };
}
