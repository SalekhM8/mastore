import { markTrialPlanApplied, trialsEndedUnapplied } from "@/db/billing";
import { claimEmail, lifecycleCandidates, releaseEmail } from "@/db/lifecycle";
import { ordersThisMonth } from "@/db/usage";
import { dueEmails, type LifecycleKind } from "@/domain/lifecycle";
import { renderLifecycle } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { type AskedAt, type Question, signFeedback } from "@/lib/feedback-token";
import { withContext } from "@/lib/log";
import { enforceCurrentPlan } from "@/lib/operations/plan";
import { inngest } from "./client";

const SURVEY: Partial<Record<string, { q: Question; at: AskedAt }>> = {
  trial_day10_question: { q: "disappointment", at: "trial_day_10" },
  paid_day30_question: { q: "disappointment", at: "paid_day_30" },
  trial_ended: { q: "exit", at: "trial_ended" },
};

/** One pass: every due email for every candidate workspace, each claimed before it is sent. */
export async function runLifecycleEmails(now = new Date()): Promise<{ sent: number; failed: number }> {
  const e = env();
  const log = withContext({ channel: "email" });
  const appUrl = e.APP_URL.replace(/\/$/, "");
  let sent = 0;
  let failed = 0;
  for (const w of await lifecycleCandidates(now)) {
    if (!w.owner_email) continue;
    const subscribed = w.stripe_subscription_id !== null && w.billing_status !== "cancelled";
    const orders = subscribed || w.billing_status === "trialing" ? await ordersThisMonth(w.id, now) : 0;
    const due = dueEmails(
      {
        createdAt: new Date(w.created_at),
        trialEndsAt: w.trial_ends_at ? new Date(w.trial_ends_at) : null,
        status: w.billing_status,
        subscribed,
        exempt: w.exempt,
        plan: w.plan,
        connectedMarketplaces: w.connected,
        ordersThisMonth: orders,
        sent: new Set(w.sent),
        pastDueSince: w.past_due_since ? new Date(w.past_due_since) : null,
      },
      now,
    );
    for (const kind of due) {
      if (!(await claimEmail(w.id, kind))) continue;
      const survey = SURVEY[kind];
      const token = survey ? signFeedback(e.OAUTH_STATE_SECRET, { w: w.id, q: survey.q, at: survey.at }) : "";
      const msg = renderLifecycle(kind as LifecycleKind, {
        appUrl,
        workspaceName: w.name,
        plan: w.plan,
        connectedMarketplaces: w.connected,
        ordersThisMonth: orders,
        bookingUrl: e.BOOKING_URL ?? null,
        answerUrl: (a) => `${appUrl}/feedback?t=${encodeURIComponent(token)}&a=${a}`,
        pastDueSince: w.past_due_since ? new Date(w.past_due_since) : null,
      });
      const res = await sendEmail({ to: w.owner_email, ...msg });
      if (res.ok) sent++;
      else {
        failed++;
        await releaseEmail(w.id, kind);
        log.warn({ workspaceId: w.id, kind, reason: res.reason }, "lifecycle email not sent");
      }
    }
  }
  return { sent, failed };
}

/**
 * A plan chosen during the trial takes over when the trial ends. Stripe's webhook normally applies
 * it; this hourly pass catches a missed or late event, once per trial end.
 */
export async function applyPlansAfterTrial(now = new Date()): Promise<{ applied: number }> {
  let applied = 0;
  for (const w of await trialsEndedUnapplied(now)) {
    await enforceCurrentPlan(w.id, now);
    await markTrialPlanApplied(w.id, now);
    applied++;
  }
  return { applied };
}

export const lifecycleEmails = inngest.createFunction(
  { id: "lifecycle-emails", triggers: [{ cron: "7 * * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => {
    await step.run("plans-after-trial", () => applyPlansAfterTrial());
    return step.run("send", () => runLifecycleEmails());
  },
);
