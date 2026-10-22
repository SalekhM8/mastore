import { z } from "zod";
import {
  cancelClosure,
  exportListings,
  exportProducts,
  exportSales,
  leaveWorkspace,
  renameWorkspace,
  requestClosure,
  setWeeklyEmail,
} from "@/db/account";
import { getWorkspaceBilling } from "@/db/billing";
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
import { closureDeletesAt, closureRequestedAt, type ExportFile, poundsCell, toCsv } from "@/domain/account";
import { access, type BillingState, currentPlan } from "@/domain/billing";
import { hasFeature, PLANS } from "@/domain/plans";
import { renderClosure, renderInvite } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { stripe } from "@/lib/stripe";

/**
 * The team and the account, as plain functions the web's forms and the phone app both call. They
 * report what happened; each caller words it (the app never names a plan, a price or a subscription,
 * store rules). Who may do what (the owner) is checked by the caller.
 */

export interface Owner {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  email: string | null;
}

export async function renameWorkspaceOp(
  o: Owner,
  raw: unknown,
): Promise<{ kind: "invalid" } | { kind: "unchanged" } | { kind: "renamed"; name: string }> {
  const parsed = z.string().trim().min(1).max(80).safeParse(raw);
  if (!parsed.success) return { kind: "invalid" };
  if (parsed.data === o.workspaceName) return { kind: "unchanged" };
  await renameWorkspace(o.workspaceId, parsed.data);
  await logActivity({
    workspaceId: o.workspaceId,
    message: `${o.email ?? "The owner"} renamed the workspace to ${parsed.data}.`,
    context: { actor_user_id: o.userId },
  });
  return { kind: "renamed", name: parsed.data };
}

export type InviteResult =
  | { kind: "invalid_email" }
  | { kind: "no_team" }
  | { kind: "already_member"; email: string }
  | { kind: "full"; seats: number }
  | { kind: "sent"; email: string; emailed: boolean; days: number };

/** Invites someone by email, or sends a fresh link if they were invited before. */
export async function inviteOp(
  o: Owner,
  billing: BillingState,
  raw: unknown,
  resendRequested: boolean,
): Promise<InviteResult> {
  const parsed = z.string().trim().toLowerCase().email().max(320).safeParse(raw);
  if (!parsed.success) return { kind: "invalid_email" };
  const email = parsed.data;
  const plan = currentPlan(billing);
  if (!hasFeature(plan, "team")) return { kind: "no_team" };
  if (await isMemberEmail(o.workspaceId, email)) return { kind: "already_member", email };
  // "Send again" only counts for someone already invited: a new email always needs a free login.
  const resend = resendRequested && (await listOpenInvites(o.workspaceId)).some((i) => i.email === email);
  if (!resend && (await seatsTaken(o.workspaceId)) >= PLANS[plan].seats)
    return { kind: "full", seats: PLANS[plan].seats };
  const { token } = await upsertInvite({ workspaceId: o.workspaceId, email, invitedBy: o.userId });
  const link = `${env().APP_URL.replace(/\/$/, "")}/invite/${token}`;
  const sent = await sendEmail({
    to: email,
    ...renderInvite({ workspaceName: o.workspaceName, inviterEmail: o.email, link, days: INVITE_DAYS }),
  });
  await logActivity({
    workspaceId: o.workspaceId,
    message: `${o.email ?? "The owner"} invited ${email} to the team.`,
    context: { actor_user_id: o.userId },
  });
  return { kind: "sent", email, emailed: sent.ok, days: INVITE_DAYS };
}

export async function cancelInviteOp(workspaceId: string, inviteId: string): Promise<boolean> {
  return z.string().uuid().safeParse(inviteId).success && revokeInvite(workspaceId, inviteId);
}

/** Removes a member: their access ends at once, including any AI assistant connection they made. */
export async function removeMemberOp(
  o: Owner,
  target: string,
): Promise<{ kind: "self" } | { kind: "not_member" } | { kind: "removed"; email: string | null }> {
  if (!z.string().uuid().safeParse(target).success) return { kind: "not_member" };
  if (target === o.userId) return { kind: "self" };
  const who = (await listMembers(o.workspaceId)).find((m) => m.user_id === target);
  if (!(await removeMember(o.workspaceId, target))) return { kind: "not_member" };
  await logActivity({
    workspaceId: o.workspaceId,
    level: "warn",
    message: `${o.email ?? "The owner"} removed ${who?.email ?? "a member"} from the team.`,
    context: { actor_user_id: o.userId },
  });
  return { kind: "removed", email: who?.email ?? null };
}

export async function setWeeklyEmailOp(workspaceId: string, on: boolean): Promise<void> {
  await setWeeklyEmail(workspaceId, on);
}

/**
 * Sets the subscription to end at its period end rather than cancelling it outright, so nothing more
 * is charged and a cancelled closure can switch renewal back on. True when Stripe agreed, or there is
 * nothing to change.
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
 * disconnects every marketplace and closes the workspace; until then it can be cancelled. Renewal
 * stops at once. `renewalStopped` false when the payment provider refused that step.
 */
export async function requestClosureOp(
  o: Owner,
  billing: BillingState,
  typed: unknown,
): Promise<
  { kind: "mismatch" } | { kind: "already" } | { kind: "requested"; closesOn: Date; renewalStopped: boolean }
> {
  if (String(typed ?? "").trim() !== o.workspaceName.trim()) return { kind: "mismatch" };
  const row = await getWorkspaceBilling(o.workspaceId);
  if (closureRequestedAt(row?.settings)) return { kind: "already" };
  const now = new Date();
  await requestClosure(o.workspaceId, now);
  const live = billing.subscriptionId !== null && billing.status !== "cancelled";
  const stopped = live ? await setRenewal(o.workspaceId, billing.subscriptionId, true) : true;
  const closesOn = closureDeletesAt(now);
  await logActivity({
    workspaceId: o.workspaceId,
    level: "warn",
    message: `${o.email ?? "The owner"} asked to close this workspace. It closes on ${closesOn.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" })} unless the closure is cancelled.`,
    context: { actor_user_id: o.userId },
  });
  if (o.email) {
    const res = await sendEmail({
      to: o.email,
      ...renderClosure("requested", { appUrl: env().APP_URL, workspaceName: o.workspaceName, closesOn }),
    });
    if (!res.ok)
      withContext({ workspaceId: o.workspaceId, channel: "email" }).warn(
        { reason: res.reason },
        "closure email not sent",
      );
  }
  return { kind: "requested", closesOn, renewalStopped: stopped };
}

export async function cancelClosureOp(
  o: Owner,
  billing: BillingState,
): Promise<{ kind: "none" } | { kind: "cancelled"; renewed: boolean; needsPlan: boolean }> {
  if (!(await cancelClosure(o.workspaceId))) return { kind: "none" };
  const live = billing.subscriptionId !== null && billing.status !== "cancelled";
  const renewed = live ? await setRenewal(o.workspaceId, billing.subscriptionId, false) : true;
  await logActivity({
    workspaceId: o.workspaceId,
    message: `${o.email ?? "The owner"} cancelled the closure. The workspace stays open.`,
    context: { actor_user_id: o.userId },
  });
  // With no running subscription the workspace now needs a plan, like any other without one.
  const needsPlan = !live && !billing.exempt && access(billing, new Date()).kind === "locked";
  return { kind: "cancelled", renewed, needsPlan };
}

/** A member leaves. Their access ends at once; the owner can't leave this way. */
export async function leaveOp(
  workspaceId: string,
  userId: string,
  email: string | null,
  role: "owner" | "member",
): Promise<{ kind: "owner" } | { kind: "not_member" } | { kind: "left" }> {
  if (role === "owner") return { kind: "owner" };
  if (!(await leaveWorkspace(workspaceId, userId))) return { kind: "not_member" };
  await logActivity({
    workspaceId,
    level: "warn",
    message: `${email ?? "A member"} left the team.`,
    context: { actor_user_id: userId },
  });
  return { kind: "left" };
}

/** The owner's data export as CSV: no buyer details. */
export async function exportCsv(workspaceId: string, file: ExportFile): Promise<string> {
  if (file === "products") {
    const rows = await exportProducts(workspaceId);
    return toCsv(
      ["product_id", "title", "status", "sku", "barcode", "price_gbp", "cost_gbp", "stock"],
      rows.map((r) => [
        r.product_id,
        r.title,
        r.status,
        r.sku,
        r.barcode,
        poundsCell(r.price_minor),
        poundsCell(r.cost_minor),
        r.on_hand,
      ]),
    );
  }
  if (file === "listings") {
    const rows = await exportListings(workspaceId);
    return toCsv(
      ["marketplace", "account", "listing_id", "sku", "title", "status", "price_gbp", "quantity"],
      rows.map((r) => [
        r.channel,
        r.account,
        r.external_listing_id,
        r.sku,
        r.title,
        r.status,
        poundsCell(r.price_minor),
        r.quantity,
      ]),
    );
  }
  const since = new Date();
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  const rows = await exportSales(workspaceId, since);
  return toCsv(
    ["sold_at", "marketplace", "order_id", "sku", "title", "quantity", "unit_price_gbp", "cancelled"],
    rows.map((r) => [
      new Date(r.occurred_at).toISOString(),
      r.channel,
      r.order_id,
      r.sku,
      r.title,
      r.quantity,
      poundsCell(r.unit_price_minor),
      r.cancelled ? "yes" : "no",
    ]),
  );
}
