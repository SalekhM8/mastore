/**
 * Ops: the Monday scoreboard from docs/master-plan.md section 5, for last week (Monday to Sunday,
 * UK time). Read-only. Billing-exempt (founder and test) workspaces are left out.
 *
 * Usage: pnpm dlx tsx --env-file=.env.local scripts/ops/scoreboard.mts [YYYY-MM-DD of a Monday]
 * Ad spend and site visits come from the Meta and TikTok dashboards; add them by hand.
 */
import { db } from "@/db/client";
import { lastWeek } from "@/jobs/weekly";

const arg = process.argv[2];
const { from, to } = lastWeek(arg ? new Date(`${arg}T12:00:00Z`) : new Date());
const sql = db();
const real = sql`coalesce((w.feature_flags->>'billing_exempt')::boolean, false) = false and w.deleted_at is null`;

const trials = await sql<{ source: string; n: number }[]>`
  select coalesce(w.signup_source, 'direct') as source, count(*)::int as n
  from public.workspaces w where ${real} and w.created_at >= ${from} and w.created_at < ${to}
  group by 1 order by 2 desc`;

// Activated: within 72 hours of sign-up, 2+ marketplaces connected and 1+ product syncing.
const activated = await sql<{ cohort: number; activated: number }[]>`
  select count(*)::int as cohort,
         count(*) filter (where
           (select count(*) from public.channel_accounts a
             where a.workspace_id = w.id and a.created_at <= w.created_at + interval '72 hours') >= 2
           and exists (select 1 from public.channel_listings l
             where l.workspace_id = w.id and l.managed and l.status = 'active' and l.created_at <= w.created_at + interval '72 hours')
         )::int as activated
  from public.workspaces w where ${real} and w.created_at >= ${from} and w.created_at < ${to}`;

// Trials that ended last week, and how many of those are now paying.
const conversion = await sql<{ ended: number; paid: number }[]>`
  select count(*)::int as ended,
         count(*) filter (where w.stripe_subscription_id is not null and w.billing_status in ('active','past_due'))::int as paid
  from public.workspaces w where ${real} and w.trial_ends_at >= ${from} and w.trial_ends_at < ${to}`;

const paying = await sql<{ plan: string; n: number }[]>`
  select w.plan, count(*)::int as n from public.workspaces w
  where ${real} and w.stripe_subscription_id is not null and w.billing_status in ('active','past_due')
  group by 1 order by 1`;

const answers = await sql<{ question: string; answer: string; n: number }[]>`
  select f.question, f.answer, count(*)::int as n from public.feedback_answers f
  join public.workspaces w on w.id = f.workspace_id
  where ${real} and f.created_at >= ${from} and f.created_at < ${to}
  group by 1, 2 order by 1, 3 desc`;

const allTimeDisappointed = await sql<{ very: number; total: number }[]>`
  select count(*) filter (where f.answer = 'very')::int as very, count(*)::int as total
  from public.feedback_answers f join public.workspaces w on w.id = f.workspace_id
  where ${real} and f.question = 'disappointment'`;

const orders = await sql<{ n: number }[]>`
  select count(distinct (e.source_channel_account_id, e.metadata->>'external_order_id'))::int as n
  from public.ledger_events e join public.workspaces w on w.id = e.workspace_id
  where ${real} and e.kind = 'sale' and e.occurred_at >= ${from} and e.occurred_at < ${to}`;

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
const pct = (a: number, b: number) => (b === 0 ? "n/a" : `${Math.round((a / b) * 100)}%`);
const a = activated[0] ?? { cohort: 0, activated: 0 };
const c = conversion[0] ?? { ended: 0, paid: 0 };
const d = allTimeDisappointed[0] ?? { very: 0, total: 0 };
const totalTrials = trials.reduce((n, t) => n + t.n, 0);

console.log(`\nScoreboard, week of ${fmt(from)} to ${fmt(new Date(to.getTime() - 3_600_000))}\n`);
console.log(`Trials started: ${totalTrials}`);
for (const t of trials) console.log(`  ${t.source.padEnd(16)} ${t.n}`);
console.log(`Activated within 72h: ${a.activated} of ${a.cohort} (${pct(a.activated, a.cohort)})  target 50%`);
console.log(`Trials ended last week: ${c.ended}, now paying: ${c.paid} (${pct(c.paid, c.ended)})  target 25%`);
console.log(`Paying now: ${paying.reduce((n, p) => n + p.n, 0)}  ${paying.map((p) => `${p.plan} ${p.n}`).join(", ")}`);
console.log(`Very disappointed, all time: ${d.very} of ${d.total} (${pct(d.very, d.total)})  target 40%${d.total < 30 ? ", under 30 answers: a direction, not a verdict" : ""}`);
console.log("Answers this week:");
for (const r of answers) console.log(`  ${r.question.padEnd(15)} ${r.answer.padEnd(11)} ${r.n}`);
if (answers.length === 0) console.log("  none");
console.log(`Orders synced this week: ${orders[0]?.n ?? 0}`);
console.log("\nAdd by hand: ad spend, site visits. Cost per trial = spend / trials (cap £19). Then apply the rules in docs/master-plan.md.\n");
await sql.end();
process.exit(0);
