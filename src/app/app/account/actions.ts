"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cancelClosureOp, leaveOp, requestClosureOp, setWeeklyEmailOp } from "@/lib/operations/account";
import { requireOwner, requireWorkspace, WORKSPACE_COOKIE } from "@/lib/workspace";

function back(kind: "notice" | "error", message: string, hash = ""): never {
  redirect(`/app/account?${kind}=${encodeURIComponent(message)}${hash}`);
}

/** Weekly sales email on or off. */
export async function setWeeklyEmailAction(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner({ gate: false });
  const on = formData.get("on") === "1";
  await setWeeklyEmailOp(workspace.id, on);
  back("notice", on ? "Weekly sales email turned on." : "Weekly sales email turned off.", "#emails");
}

/** The owner asks to close the workspace (see requestClosureOp). */
export async function requestClosureAction(formData: FormData): Promise<void> {
  const { workspace, billing, email, userId } = await requireOwner({ gate: false });
  const r = await requestClosureOp(
    { workspaceId: workspace.id, workspaceName: workspace.name, userId, email },
    billing,
    formData.get("confirm"),
  );
  if (r.kind === "mismatch") back("error", "Type the workspace name exactly to confirm.", "#close");
  if (r.kind === "already") back("notice", "Closure is already requested.", "#close");
  if (!r.renewalStopped) {
    back(
      "error",
      "Closure requested, but Stripe could not stop your subscription renewing. Cancel it under Card, invoices and cancellation on the Billing page.",
      "#close",
    );
  }
  back("notice", "Closure requested. We have emailed you the date.", "#close");
}

export async function cancelClosureAction(): Promise<void> {
  const { workspace, billing, email, userId } = await requireOwner({ gate: false });
  const r = await cancelClosureOp({ workspaceId: workspace.id, workspaceName: workspace.name, userId, email }, billing);
  if (r.kind === "none") back("error", "There is no closure to cancel.", "#close");
  if (!r.renewed) {
    back(
      "error",
      "Closure cancelled, but Stripe could not switch renewal back on. Turn it on under Card, invoices and cancellation on the Billing page.",
      "#close",
    );
  }
  back(
    "notice",
    r.needsPlan
      ? "Closure cancelled. Choose a plan on the Billing page to keep using Mastore."
      : "Closure cancelled. Your workspace stays open.",
    "#close",
  );
}

/** A member leaves the workspace. Their access ends at once; the owner cannot leave this way. */
export async function leaveWorkspaceAction(): Promise<void> {
  const { workspace, role, userId, email } = await requireWorkspace({ gate: false });
  const r = await leaveOp(workspace.id, userId, email, role);
  if (r.kind === "owner") back("error", "The owner cannot leave. Close the workspace instead.");
  if (r.kind === "not_member") back("error", "You are not a member of this workspace.");
  (await cookies()).delete(WORKSPACE_COOKIE);
  redirect("/app");
}
