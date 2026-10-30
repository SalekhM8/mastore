import { db } from "@/db/client";
import { claimEmail, releaseEmail } from "@/db/lifecycle";
import { problemSummary } from "@/db/ops";
import { lowStock, salesSummary } from "@/db/sales";
import { type BillingColumns, billingState, currentPlan } from "@/domain/billing";
import { hasFeature } from "@/domain/plans";
import { renderWeekly } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { inngest } from "./client";
import { CHANNEL_LABEL } from "./connectors";

/**
 * Monday 8am UK: last week's sales, and anything waiting for the seller (a disconnected shop, open
 * problems, returns to decide, items sold after selling out), to each workspace owner. Skipped for a
 * workspace with no orders and nothing waiting, one that turned it off (settings.weekly_email =
 * false), or one that is locked.
 */

/** Last Monday 00:00 to this Monday 00:00, UK time, for a run at `now` (a Monday morning). */
export function lastWeek(now: Date): { from: Date; to: Date; key: string } {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  const mondayNoon = new Date(`${ymd}T12:00:00Z`);
  mondayNoon.setUTCDate(mondayNoon.getUTCDate() - ((dow + 6) % 7));
  const startOf = (noon: Date) => {
    const d = noon.toISOString().slice(0, 10);
    // Midnight UK: try 00:00Z then shift by the UK offset at that moment.
    const guess = new Date(`${d}T00:00:00Z`);
    const h = Number(
      new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hourCycle: "h23" }).format(guess),
    );
    return new Date(guess.getTime() - h * 3_600_000);
  };
  const to = startOf(mondayNoon);
  const prevNoon = new Date(mondayNoon.getTime() - 7 * 86_400_000);
  const from = startOf(prevNoon);
  return { from, to, key: `weekly_${prevNoon.toISOString().slice(0, 10)}` };
}

export async function runWeeklyEmails(now = new Date()): Promise<{ sent: number; skipped: number }> {
  const e = env();
  const log = withContext({ channel: "email" });
  const { from, to, key } = lastWeek(now);
  const before = new Date(from.getTime() - 7 * 86_400_000);
  const rows = await db()<({ id: string; name: string; owner_email: string | null } & BillingColumns)[]>`
    select w.id, w.name, w.billing_status, w.stripe_subscription_id, w.trial_ends_at, w.feature_flags, w.plan,
           w.billing_interval,
           (select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1) as owner_email
    from public.workspaces w
    where w.deleted_at is null
      and coalesce((w.settings->>'weekly_email')::boolean, true)
      and (coalesce((w.feature_flags->>'billing_exempt')::boolean, false)
           or w.billing_status in ('trialing','active','past_due'))
      and exists (select 1 from public.channel_accounts a where a.workspace_id = w.id and a.deleted_at is null)`;
  let sent = 0;
  let skipped = 0;
  for (const w of rows) {
    if (!w.owner_email) continue;
    const s = await salesSummary(w.id, from, to);
    const problems = await problemSummary(w.id, from, to);
    const waiting =
      problems.disconnected.length +
      problems.openProblems +
      problems.stoppedUpdates +
      problems.returnsWaiting +
      problems.oversells;
    if (s.orders === 0 && waiting === 0) {
      skipped++;
      continue;
    }
    if (!(await claimEmail(w.id, key))) continue;
    const prev = await salesSummary(w.id, before, from);
    const lastDay = new Date(to.getTime() - 3_600_000);
    const fmt = (d: Date) =>
      d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
    const msg = renderWeekly({
      appUrl: e.APP_URL,
      workspaceName: w.name,
      weekLabel: `week of ${fmt(from)} to ${fmt(lastDay)}`,
      revenueMinor: s.revenueMinor,
      orders: s.orders,
      units: s.units,
      bestMarketplace: s.byMarketplace[0]
        ? (CHANNEL_LABEL[s.byMarketplace[0].channel as keyof typeof CHANNEL_LABEL] ?? s.byMarketplace[0].channel)
        : null,
      topSeller: s.bestSellers[0]?.title ?? null,
      lastUnitsSold: s.overSellsPrevented,
      lowStock: await lowStock(w.id),
      previousRevenueMinor: prev.revenueMinor,
      disconnected: problems.disconnected.map((c) => CHANNEL_LABEL[c] ?? c),
      openProblems: problems.openProblems,
      stoppedUpdates: problems.stoppedUpdates,
      returnsWaiting: problems.returnsWaiting,
      oversells: problems.oversells,
      salesPage: hasFeature(currentPlan(billingState(w), now), "dashboard"),
    });
    const res = await sendEmail({ to: w.owner_email, ...msg });
    if (res.ok) sent++;
    else {
      await releaseEmail(w.id, key);
      log.warn({ workspaceId: w.id, reason: res.reason }, "weekly email not sent");
    }
  }
  return { sent, skipped };
}

export const weeklyEmails = inngest.createFunction(
  {
    id: "weekly-sales-email",
    triggers: [{ cron: "TZ=Europe/London 0 8 * * 1" }],
    retries: 1,
    concurrency: { limit: 1 },
  },
  async ({ step }) => step.run("send", () => runWeeklyEmails()),
);
