import type { LifecycleKind } from "@/domain/lifecycle";
import { PLANS, type PlanId, planForOrders } from "@/domain/plans";

/**
 * The trial and plan emails, written as the founder. Plain words, one ask each. Every email has a
 * text part that says the same as the HTML.
 */

export interface LifecycleContext {
  readonly appUrl: string;
  readonly workspaceName: string;
  readonly plan: PlanId;
  readonly connectedMarketplaces: number;
  readonly ordersThisMonth: number;
  readonly bookingUrl: string | null;
  /** Builds a one-click answer link for the survey emails. */
  readonly answerUrl: (answer: string) => string;
}

export interface Rendered {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const ORANGE = "#ff5b32";
const INK = "#1a1a1a";
const INK2 = "#4b4642";

function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

type Block =
  | { p: string }
  | { button: { label: string; href: string } }
  | { choices: { label: string; href: string }[] };

function render(subject: string, blocks: Block[]): Rendered {
  const sign = "Salekh\nFounder, Mastore";
  const text = [
    ...blocks.map((b) =>
      "p" in b
        ? b.p
        : "button" in b
          ? `${b.button.label}: ${b.button.href}`
          : b.choices.map((c) => `- ${c.label}: ${c.href}`).join("\n"),
    ),
    sign,
  ].join("\n\n");
  const body = blocks
    .map((b) => {
      if ("p" in b) return `<p style="margin:0 0 16px;color:${INK};font-size:16px;line-height:24px">${esc(b.p)}</p>`;
      if ("button" in b)
        return `<p style="margin:24px 0"><a href="${esc(b.button.href)}" style="display:inline-block;background:${ORANGE};color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:12px">${esc(b.button.label)}</a></p>`;
      return `<p style="margin:16px 0">${b.choices
        .map(
          (c) =>
            `<a href="${esc(c.href)}" style="display:block;margin:0 0 8px;padding:12px 16px;border:1px solid #e8e1d3;border-radius:12px;color:${INK};text-decoration:none;font-weight:600">${esc(c.label)}</a>`,
        )
        .join("")}</p>`;
    })
    .join("");
  const html = `<!doctype html><html><body style="margin:0;background:#fcf1de;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto;padding:32px 20px"><div style="background:#fff;border-radius:20px;padding:28px">${body}<p style="margin:24px 0 0;color:${INK2};font-size:15px;line-height:22px">Salekh<br>Founder, Mastore</p></div><p style="color:${INK2};font-size:12px;line-height:18px;margin:16px 4px 0">You get this because you have a Mastore account. Salekh Ventures Ltd, 66 Gladstone Road, Birmingham B11 1LW.</p></div></body></html>`;
  return { subject, text, html };
}

/** Monday's summary of last week. */
export function renderWeekly(input: {
  appUrl: string;
  workspaceName: string;
  weekLabel: string;
  revenueMinor: number;
  orders: number;
  units: number;
  bestMarketplace: string | null;
  topSeller: string | null;
  overSellsPrevented: number;
  lowStock: { title: string; onHand: number }[];
  previousRevenueMinor: number;
}): Rendered {
  const app = input.appUrl.replace(/\/$/, "");
  const money = (m: number) =>
    `£${(m / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const diff =
    input.previousRevenueMinor > 0
      ? ` (${Math.round(((input.revenueMinor - input.previousRevenueMinor) / input.previousRevenueMinor) * 100)}% on the week before)`
      : "";
  const blocks: Block[] = [
    { p: `${input.workspaceName}, ${input.weekLabel}:` },
    {
      p: `${money(input.revenueMinor)} in sales${diff}, ${plural(input.orders, "order")}, ${plural(input.units, "item")} sold.`,
    },
  ];
  if (input.bestMarketplace) blocks.push({ p: `Best marketplace: ${input.bestMarketplace}.` });
  if (input.topSeller) blocks.push({ p: `Top seller: ${input.topSeller}.` });
  blocks.push({
    p:
      input.overSellsPrevented > 0
        ? `Oversells prevented: ${input.overSellsPrevented}. Each time, your last one sold and Mastore took it off everywhere else straight away.`
        : "No oversells to prevent this week.",
  });
  if (input.lowStock.length > 0) {
    blocks.push({
      p: `Running low: ${input.lowStock.map((l) => `${l.title} (${l.onHand === 0 ? "sold out" : `${l.onHand} left`})`).join(", ")}.`,
    });
  }
  blocks.push({ button: { label: "See your sales", href: `${app}/app/sales?days=7` } });
  blocks.push({ p: `Don't want this email? Turn it off at ${app}/app/billing#emails.` });
  return render(`Your week: ${money(input.revenueMinor)} across ${plural(input.orders, "order")}`, blocks);
}

/** A team invite. Sent by the owner's action, not the hourly job. */
export function renderInvite(input: {
  workspaceName: string;
  inviterEmail: string | null;
  link: string;
  days: number;
}): Rendered {
  return render(`Join ${input.workspaceName} on Mastore`, [
    {
      p: `${input.inviterEmail ?? "The owner"} has invited you to help run ${input.workspaceName} on Mastore: products, stock and orders across their marketplaces.`,
    },
    { button: { label: "Accept the invite", href: input.link } },
    { p: `The link works for ${input.days} days. Not expecting this? Ignore it and nothing happens.` },
  ]);
}

/**
 * Sync stop: "stopping" when the app locks (sync carries on until `stopsOn`), "stopped" when it ends.
 * `why` is the lock reason in plain words, e.g. "Your trial has ended".
 */
export function renderSyncStop(
  kind: "stopping" | "stopped",
  input: { appUrl: string; workspaceName: string; why: string; stopsOn: Date },
): Rendered {
  const app = input.appUrl.replace(/\/$/, "");
  const day = input.stopsOn.toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Europe/London",
  });
  if (kind === "stopping") {
    return render(`Mastore stops syncing ${input.workspaceName} on ${day}`, [
      { p: `${input.why}. Mastore is still keeping your stock in sync across your marketplaces until ${day}.` },
      {
        p: "After that, a sale on one marketplace no longer changes stock on the others, so the same item could sell twice. Your listings stay exactly as they are.",
      },
      { button: { label: "Choose a plan", href: `${app}/app/billing` } },
    ]);
  }
  return render(`Mastore has stopped syncing ${input.workspaceName}`, [
    {
      p: "Stock is no longer kept in sync across your marketplaces. A sale on one no longer changes stock on the others, so check your stock before the same item sells twice.",
    },
    {
      p: "Your listings are exactly as they were. Choose a plan and Mastore catches up with the orders and stock changes it missed.",
    },
    { button: { label: "Choose a plan", href: `${app}/app/billing` } },
  ]);
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

export function renderLifecycle(kind: LifecycleKind, c: LifecycleContext): Rendered {
  const app = c.appUrl.replace(/\/$/, "");
  if (kind === "trial_day1_call") {
    return render("Want a hand setting up Mastore?", [
      { p: "Hi, I'm Salekh. I built Mastore." },
      {
        p: "If you'd like, I'll get your shops connected and in sync with you on a 15-minute call. No sales pitch, just setup.",
      },
      c.bookingUrl
        ? { button: { label: "Book a 15-minute call", href: c.bookingUrl } }
        : { p: "Just reply to this email with a time that suits you." },
      {
        p: "Prefer to do it yourself? Connect the marketplace you sell on most, then a second one. That's when stock starts staying in sync.",
      },
    ]);
  }
  if (kind === "trial_day2_nudge") {
    const n = c.connectedMarketplaces;
    return render(n === 0 ? "Connect your first marketplace" : "One more marketplace and you're synced", [
      {
        p:
          n === 0
            ? "Your Mastore trial is running, but no marketplace is connected yet. It takes about a minute: sign in to the marketplace and press Allow."
            : "You've connected 1 marketplace. Mastore keeps stock in sync once a second one is connected, so a sale on one takes the item off the other.",
      },
      {
        button: {
          label: n === 0 ? "Connect a marketplace" : "Connect your second marketplace",
          href: `${app}/app/channels`,
        },
      },
      { p: "Stuck on a step? Reply and tell me where. I read every reply." },
    ]);
  }
  if (kind === "trial_day10_question" || kind === "paid_day30_question") {
    return render("One quick question", [
      { p: "How would you feel if you could no longer use Mastore?" },
      {
        choices: [
          { label: "Very disappointed", href: c.answerUrl("very") },
          { label: "Somewhat disappointed", href: c.answerUrl("somewhat") },
          { label: "Not disappointed", href: c.answerUrl("not") },
        ],
      },
      { p: "One click is all it takes. If you have a minute more, reply and tell me why." },
    ]);
  }
  if (kind === "trial_ending") {
    const fit = PLANS[planForOrders(c.ordersThisMonth)];
    return render("Your Mastore trial ends in 3 days", [
      {
        p: `${c.workspaceName} has ${plural(c.connectedMarketplaces, "marketplace")} connected and ${plural(c.ordersThisMonth, "order")} this month.`,
      },
      {
        p: `Choose a plan to keep stock in sync after the trial. Going by your orders, ${fit.name} fits: £${fit.monthly / 100} a month. Nothing changes on your listings.`,
      },
      { button: { label: "Choose a plan", href: `${app}/app/billing` } },
    ]);
  }
  if (kind === "trial_ended") {
    return render("What stopped you?", [
      {
        p: "Your Mastore trial has ended. Your listings are exactly as they were. Stock stays in sync for 7 more days; pick a plan any time to keep it going.",
      },
      { p: "Would you tell me the main reason you didn't continue? One click:" },
      {
        choices: [
          { label: "The price", href: c.answerUrl("price") },
          { label: "Something I need is missing", href: c.answerUrl("missing") },
          { label: "Something didn't work", href: c.answerUrl("bug") },
          { label: "I didn't really need it", href: c.answerUrl("not_needed") },
        ],
      },
      { p: "It genuinely decides what I build next." },
    ]);
  }
  // over_limit_<month>
  const plan = PLANS[c.plan];
  const next = planForOrders(c.ordersThisMonth);
  return render(`You've gone over ${plan.name}'s orders this month`, [
    {
      p: `${c.workspaceName} has had ${plural(c.ordersThisMonth, "order")} this month. ${plan.name} includes ${plan.orderLimit?.toLocaleString("en-GB") ?? "unlimited"}.`,
    },
    { p: `Sync keeps running as normal. To stay within your plan, move to ${PLANS[next].name}.` },
    { button: { label: `Move to ${PLANS[next].name}`, href: `${app}/app/billing` } },
  ]);
}
