"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getWorkspaceBilling, toState } from "@/db/billing";
import { logActivity } from "@/db/ops";
import { acceptInvite, findInvite } from "@/db/team";
import { currentPlan } from "@/domain/billing";
import { hasFeature, PLANS } from "@/domain/plans";
import { currentUser } from "@/lib/supabase/server";
import { WORKSPACE_COOKIE } from "@/lib/workspace";

/** Joins the workspace named by the invite, if the signed-in email is the one invited. */
export async function joinWorkspace(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const back = (msg: string): never =>
    redirect(`/invite/${encodeURIComponent(token)}?error=${encodeURIComponent(msg)}`);
  const user = await currentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  const invite = (await findInvite(token)) ?? back("This invite link is not valid.");
  if ((user.email ?? "").toLowerCase() !== invite.email) {
    back(`This invite is for ${invite.email}. Sign in with that address to accept it.`);
  }
  const ws = await getWorkspaceBilling(invite.workspace_id);
  const plan = ws ? currentPlan(toState(ws)) : "starter";
  if (!hasFeature(plan, "team")) back("This workspace no longer has team logins. Ask the owner to check their plan.");
  const res = await acceptInvite({ token, userId: user.id, seats: PLANS[plan].seats });
  if (res.result === "invalid") back("This invite has expired, was cancelled, or was already used. Ask for a new one.");
  if (res.result === "full") back("Every login on this workspace's plan is taken. Ask the owner to free one up.");
  if (res.result === "joined") {
    await logActivity({
      workspaceId: invite.workspace_id,
      message: `${user.email ?? "A new member"} joined the team.`,
      context: { actor_user_id: user.id },
    });
  }
  (await cookies()).set(WORKSPACE_COOKIE, invite.workspace_id, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 60 * 60 * 24 * 365,
  });
  redirect(`/app?notice=${encodeURIComponent(`Welcome to ${invite.workspace_name}.`)}`);
}
