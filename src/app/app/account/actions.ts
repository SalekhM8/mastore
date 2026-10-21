"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cancelClosure, leaveWorkspace, requestClosure, setWeeklyEmail } from "@/db/account";
import { getWorkspaceBilling } from "@/db/billing";
import { logActivity } from "@/db/ops";
import { closureDeletesAt, closureRequestedAt } from "@/domain/account";
import { access } from "@/domain/billing";
import { renderClosure } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { stripe } from "@/lib/stripe";
import { requireOwner, requireWorkspace, WORKSPACE_COOKIE } from "@/lib/workspace";

function back(kind: "notice" | "error", message: string, hash = ""): never {
  redirect(`/app/account?${kind}=${encodeURIComponent(message)}${hash}`);
}

/** Weekly sales email on or off. */
export async function setWeeklyEmailAction(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner({ gate: false });
  const on = formData.get("on") === "1";
  await setWeeklyEmail(workspace.id, on);
  back("notice", on ? "Weekly sales email turned on." : "Weekly sales email turned off.", "#emails");
}

/**
 * Sets the subscription to end at its period end (or the trial's end) rather than cancelling it
 * outright, so nothing more is charged and a cancelled closure can switch renewal back on. True when
 * Stripe agreed, or there is nothing to change.
 */
async function setRenewal(workspaceId: string, subscriptionId: string | null, cancel: boolean): Promise<boolean> {
  const client = stripe();
  if (!client || !subscriptionId) return true;
  try {
    await client.subscriptions.update(subscriptionId, { cancel_at_period_end: cancel });
    return true;
  } catch (e) {
    withContext({ workspaceId, channel: "stripe" }).error({ err: e }, "closure renewal change failed");
    return false;
  }
}

/**
 * The owner asks to close the workspace. Nothing is removed now: in CLOSURE_DAYS the closure pass
 * (jobs/closure.ts) disconnects every marketplace and closes the workspace. Until then it can be
 * cancelled. The subscription stops renewing at once.
 */
export async function requestClosureAction(formData: FormData): Promise<void> {
  const { workspace, billing, email, userId } = await requireOwner({ gate: false });
  const typed = String(formData.get("confirm") ?? "").trim();
  if (typed !== workspace.name.trim()) back("error", "Type the workspace name exactly to confirm.", "#close");
  const row = await getWorkspaceBilling(workspace.id);
  if (closureRequestedAt(row?.settings)) back("notice", "Closure is already requested.", "#close");
  const now = new Date();
  await requestClosure(workspace.id, now);
  const live = billing.subscriptionId !== null && billing.status !== "cancelled";
  const stopped = live ? await setRenewal(workspace.id, billing.subscriptionId, true) : true;
  const closesOn = closureDeletesAt(now);
  await logActivity({
    workspaceId: workspace.id,
    level: "warn",
    message: `${email ?? "The owner"} asked to close this workspace. It closes on ${closesOn.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" })} unless the closure is cancelled.`,
    context: { actor_user_id: userId },
  });
  if (email) {
    const res = await sendEmail({
      to: email,
      ...renderClosure("requested", { appUrl: env().APP_URL, workspaceName: workspace.name, closesOn }),
    });
    if (!res.ok)
      withContext({ workspaceId: workspace.id, channel: "email" }).warn(
        { reason: res.reason },
        "closure email not sent",
      );
  }
  if (!stopped) {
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
  if (!(await cancelClosure(workspace.id))) back("error", "There is no closure to cancel.", "#close");
  const live = billing.subscriptionId !== null && billing.status !== "cancelled";
  const renewed = live ? await setRenewal(workspace.id, billing.subscriptionId, false) : true;
  await logActivity({
    workspaceId: workspace.id,
    message: `${email ?? "The owner"} cancelled the closure. The workspace stays open.`,
    context: { actor_user_id: userId },
  });
  if (!renewed) {
    back(
      "error",
      "Closure cancelled, but Stripe could not switch renewal back on. Turn it on under Card, invoices and cancellation on the Billing page.",
      "#close",
    );
  }
  // With no running subscription the workspace now needs a plan, like any other without one.
  const needsPlan = !live && !billing.exempt && access(billing, new Date()).kind === "locked";
  back(
    "notice",
    needsPlan
      ? "Closure cancelled. Choose a plan on the Billing page to keep using Mastore."
      : "Closure cancelled. Your workspace stays open.",
    "#close",
  );
}

/** A member leaves the workspace. Their access ends at once; the owner cannot leave this way. */
export async function leaveWorkspaceAction(): Promise<void> {
  const { workspace, role, userId, email } = await requireWorkspace({ gate: false });
  if (role === "owner") back("error", "The owner cannot leave. Close the workspace instead.");
  if (!(await leaveWorkspace(workspace.id, userId))) back("error", "You are not a member of this workspace.");
  await logActivity({
    workspaceId: workspace.id,
    level: "warn",
    message: `${email ?? "A member"} left the team.`,
    context: { actor_user_id: userId },
  });
  (await cookies()).delete(WORKSPACE_COOKIE);
  redirect("/app");
}
