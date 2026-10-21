"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { renameWorkspace } from "@/db/account";
import { logActivity } from "@/db/ops";
import {
  INVITE_DAYS,
  isMemberEmail,
  listMembers,
  listOpenInvites,
  removeMember,
  revokeInvite,
  seatsTaken,
  upsertInvite,
} from "@/db/team";
import { currentPlan } from "@/domain/billing";
import { hasFeature, PLANS } from "@/domain/plans";
import { renderInvite } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { requireOwner, requireWorkspace, WORKSPACE_COOKIE } from "@/lib/workspace";

function back(kind: "notice" | "error", message: string): never {
  redirect(`/app/team?${kind}=${encodeURIComponent(message)}`);
}

/** Renames the workspace. Owner only, and only the workspace the owner is in. */
export async function renameWorkspaceAction(formData: FormData): Promise<void> {
  const { workspace, userId, email } = await requireOwner();
  const parsed = z.string().trim().min(1).max(80).safeParse(formData.get("name"));
  if (!parsed.success) back("error", "Use 1 to 80 characters for the workspace name.");
  if (parsed.data === workspace.name) back("notice", "The workspace name is unchanged.");
  await renameWorkspace(workspace.id, parsed.data);
  await logActivity({
    workspaceId: workspace.id,
    message: `${email ?? "The owner"} renamed the workspace to ${parsed.data}.`,
    context: { actor_user_id: userId },
  });
  back("notice", `The workspace is now called ${parsed.data}.`);
}

/** Invites someone by email, or sends a fresh link if they were invited before. Owner only, Pro only. */
export async function inviteMember(formData: FormData): Promise<void> {
  const { workspace, billing, userId, email: ownerEmail } = await requireOwner();
  const parsed = z.string().trim().toLowerCase().email().max(320).safeParse(formData.get("email"));
  if (!parsed.success) back("error", "Enter a valid email address.");
  const email = parsed.data;
  const plan = currentPlan(billing);
  if (!hasFeature(plan, "team")) back("error", "Team logins are on the Pro plan.");
  if (await isMemberEmail(workspace.id, email)) back("error", `${email} is already in this workspace.`);
  // "Send again" only counts for someone already invited: a new email always needs a free login.
  const resend = formData.get("resend") === "1" && (await listOpenInvites(workspace.id)).some((i) => i.email === email);
  if (!resend && (await seatsTaken(workspace.id)) >= PLANS[plan].seats) {
    back("error", `All ${PLANS[plan].seats} logins on ${PLANS[plan].name} are taken or invited. Remove someone first.`);
  }
  const { token } = await upsertInvite({ workspaceId: workspace.id, email, invitedBy: userId });
  const link = `${env().APP_URL.replace(/\/$/, "")}/invite/${token}`;
  const sent = await sendEmail({
    to: email,
    ...renderInvite({ workspaceName: workspace.name, inviterEmail: ownerEmail, link, days: INVITE_DAYS }),
  });
  await logActivity({
    workspaceId: workspace.id,
    message: `${ownerEmail ?? "The owner"} invited ${email} to the team.`,
    context: { actor_user_id: userId },
  });
  if (!sent.ok) back("error", `The invite is saved, but the email did not send. Try "Send again" in a minute.`);
  back("notice", `Invite sent to ${email}. The link works for ${INVITE_DAYS} days.`);
}

export async function cancelInvite(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner();
  const id = z.string().uuid().safeParse(formData.get("inviteId"));
  if (!id.success || !(await revokeInvite(workspace.id, id.data)))
    back("error", "That invite was already used or cancelled.");
  back("notice", "Invite cancelled. The link no longer works.");
}

/** Removes a member. Their access ends at once, including any Claude or ChatGPT connection they made. */
export async function removeTeamMember(formData: FormData): Promise<void> {
  const { workspace, userId, email } = await requireOwner();
  const target = z.string().uuid().safeParse(formData.get("userId"));
  if (!target.success || target.data === userId) back("error", "You can't remove yourself.");
  const who = (await listMembers(workspace.id)).find((m) => m.user_id === target.data);
  if (!(await removeMember(workspace.id, target.data))) back("error", "That person is not a member.");
  await logActivity({
    workspaceId: workspace.id,
    level: "warn",
    message: `${email ?? "The owner"} removed ${who?.email ?? "a member"} from the team.`,
    context: { actor_user_id: userId },
  });
  back("notice", `${who?.email ?? "The member"} no longer has access.`);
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
