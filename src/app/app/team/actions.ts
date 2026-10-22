"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentPlan } from "@/domain/billing";
import { PLANS } from "@/domain/plans";
import { cancelInviteOp, inviteOp, removeMemberOp, renameWorkspaceOp } from "@/lib/operations/account";
import { requireOwner, requireWorkspace, WORKSPACE_COOKIE } from "@/lib/workspace";

function back(kind: "notice" | "error", message: string): never {
  redirect(`/app/team?${kind}=${encodeURIComponent(message)}`);
}

/** Renames the workspace. Owner only, and only the workspace the owner is in. */
export async function renameWorkspaceAction(formData: FormData): Promise<void> {
  const { workspace, userId, email } = await requireOwner();
  const r = await renameWorkspaceOp(
    { workspaceId: workspace.id, workspaceName: workspace.name, userId, email },
    formData.get("name"),
  );
  if (r.kind === "invalid") back("error", "Use 1 to 80 characters for the workspace name.");
  if (r.kind === "unchanged") back("notice", "The workspace name is unchanged.");
  back("notice", `The workspace is now called ${r.name}.`);
}

/** Invites someone by email, or sends a fresh link if they were invited before. Owner only, Pro only. */
export async function inviteMember(formData: FormData): Promise<void> {
  const { workspace, billing, userId, email } = await requireOwner();
  const r = await inviteOp(
    { workspaceId: workspace.id, workspaceName: workspace.name, userId, email },
    billing,
    formData.get("email"),
    formData.get("resend") === "1",
  );
  if (r.kind === "invalid_email") back("error", "Enter a valid email address.");
  if (r.kind === "no_team") back("error", "Team logins are on the Pro plan.");
  if (r.kind === "already_member") back("error", `${r.email} is already in this workspace.`);
  if (r.kind === "full") {
    const plan = PLANS[currentPlan(billing)];
    back("error", `All ${r.seats} logins on ${plan.name} are taken or invited. Remove someone first.`);
  }
  if (!r.emailed) back("error", `The invite is saved, but the email did not send. Try "Send again" in a minute.`);
  back("notice", `Invite sent to ${r.email}. The link works for ${r.days} days.`);
}

export async function cancelInvite(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner();
  if (!(await cancelInviteOp(workspace.id, String(formData.get("inviteId") ?? ""))))
    back("error", "That invite was already used or cancelled.");
  back("notice", "Invite cancelled. The link no longer works.");
}

/** Removes a member. Their access ends at once, including any Claude or ChatGPT connection they made. */
export async function removeTeamMember(formData: FormData): Promise<void> {
  const { workspace, userId, email } = await requireOwner();
  const r = await removeMemberOp(
    { workspaceId: workspace.id, workspaceName: workspace.name, userId, email },
    String(formData.get("userId") ?? ""),
  );
  if (r.kind === "self") back("error", "You can't remove yourself.");
  if (r.kind === "not_member") back("error", "That person is not a member.");
  back("notice", `${r.email ?? "The member"} no longer has access.`);
}

/** Switches the workspace shown, for someone who belongs to more than one. */
export async function switchWorkspace(formData: FormData): Promise<void> {
  await requireWorkspace({ gate: false });
  const id = z.string().uuid().safeParse(formData.get("workspaceId"));
  if (!id.success) redirect("/app");
  // Membership is checked on every page load (RLS); a workspace the user is not in is ignored.
  (await cookies()).set(WORKSPACE_COOKIE, id.data, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 60 * 60 * 24 * 365,
  });
  redirect("/app");
}
