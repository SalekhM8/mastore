import { claimEmail, releaseEmail } from "@/db/lifecycle";
import { logActivity } from "@/db/ops";
import { resumeSync, startSyncStopCountdown, stopSync, syncStopCandidates } from "@/db/sync-stop";
import { type Access, accessFor, billingState, syncStopStep, syncStopsAt } from "@/domain/billing";
import { renderSyncStop } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { billingConfigured } from "@/lib/stripe";
import { inngest } from "./client";

/**
 * Hourly: a workspace locked for billing keeps syncing for SYNC_STOP_DAYS, then sync stops until it
 * has a plan again. The owner is emailed when the countdown starts and when sync stops; each email
 * once per lock (keyed on the day the lock started). Paying again resumes on the next pass.
 */

function why(a: Access): string {
  if (a.kind !== "locked") return "Your Mastore account is paused";
  switch (a.reason) {
    case "trial_over":
      return "Your Mastore trial has ended";
    case "past_due":
      return "A payment for Mastore failed and the grace period has ended";
    case "paused":
      return "Your Mastore subscription is paused";
    default:
      return "Your Mastore subscription has ended";
  }
}

/** What gets sync back: a failed payment needs a card, a paused subscription resuming, else a plan. */
function action(a: Access): string {
  if (a.kind === "locked" && a.reason === "past_due") return "Update your card";
  if (a.kind === "locked" && a.reason === "paused") return "Resume your subscription";
  return "Choose a plan";
}

async function emailOnce(
  workspaceId: string,
  kind: string,
  to: string | null,
  msg: { subject: string; text: string; html: string },
): Promise<void> {
  if (!to || !(await claimEmail(workspaceId, kind))) return;
  const res = await sendEmail({ to, ...msg });
  if (!res.ok) {
    await releaseEmail(workspaceId, kind);
    withContext({ channel: "email" }).warn({ workspaceId, kind, reason: res.reason }, "sync stop email not sent");
  }
}

export async function runSyncStop(
  now = new Date(),
  /** Just this workspace: run straight after a Stripe event so paying resumes sync at once. */
  workspaceId?: string,
): Promise<{ warned: number; stopped: number; resumed: number }> {
  const out = { warned: 0, stopped: 0, resumed: 0 };
  if (!billingConfigured()) return out;
  const appUrl = env().APP_URL;
  for (const w of await syncStopCandidates(workspaceId)) {
    const s = w.settings ?? {};
    const a = accessFor(billingState(w), now, s);
    const lockedSince = typeof s.billing_locked_since === "string" ? new Date(s.billing_locked_since) : null;
    const step = syncStopStep({ locked: a.kind === "locked", lockedSince, stopped: "sync_stopped_at" in s, now });
    if (step === "warn") {
      await startSyncStopCountdown(w.id, now);
      const stopsOn = syncStopsAt(now);
      const msg = renderSyncStop("stopping", {
        appUrl,
        workspaceName: w.name,
        why: why(a),
        stopsOn,
        action: action(a),
      });
      await emailOnce(w.id, `sync_stopping_${now.toISOString().slice(0, 10)}`, w.owner_email, msg);
      await logActivity({
        workspaceId: w.id,
        level: "warn",
        message: `${msg.subject}. ${action(a)} on the Billing page to keep it going.`,
      });
      out.warned++;
    } else if (step === "stop" && lockedSince) {
      await stopSync(w.id, now);
      const msg = renderSyncStop("stopped", {
        appUrl,
        workspaceName: w.name,
        why: why(a),
        stopsOn: syncStopsAt(lockedSince),
        action: action(a),
      });
      await emailOnce(w.id, `sync_stopped_${lockedSince.toISOString().slice(0, 10)}`, w.owner_email, msg);
      await logActivity({
        workspaceId: w.id,
        level: "error",
        message: `Sync has stopped: stock no longer moves between your marketplaces. ${action(a)} on the Billing page to switch it back on.`,
      });
      out.stopped++;
    } else if (step === "resume") {
      await resumeSync(w.id);
      if ("sync_stopped_at" in s) {
        await logActivity({
          workspaceId: w.id,
          message: "Sync is back on. Mastore is catching up with the orders and stock changes it missed.",
        });
      }
      out.resumed++;
    }
  }
  return out;
}

export const syncStopPass = inngest.createFunction(
  { id: "sync-stop", triggers: [{ cron: "17 * * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => step.run("pass", () => runSyncStop()),
);
