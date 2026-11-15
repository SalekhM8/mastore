import { graceEndsAt, SYNC_STOP_DAYS, ukDate } from "@/domain/billing";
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
  /** When the current unpaid spell began, for the payment emails. */
  readonly pastDueSince?: Date | null;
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
  const html = `<!doctype html><html><body style="margin:0;background:#fcf1de;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto;padding:32px 20px"><a href="https://mastorehq.com" style="display:block;margin:0 4px 20px;text-decoration:none;color:${INK};font-size:24px;font-weight:800;letter-spacing:-0.03em;line-height:36px"><img src="https://mastorehq.com/brand/mark-128.png" width="36" height="36" alt="" style="vertical-align:middle;border:0;margin-right:10px">Mastore</a><div style="background:#fff;border-radius:20px;padding:28px">${body}<p style="margin:24px 0 0;color:${INK2};font-size:15px;line-height:22px">Salekh<br>Founder, Mastore</p></div><p style="color:${INK2};font-size:12px;line-height:18px;margin:16px 4px 0">You get this because you have a Mastore account. <a href="https://mastorehq.com" style="color:${ORANGE};text-decoration:none;font-weight:600">mastorehq.com</a></p></div></body></html>`;
  return { subject, text, html };
}

/** Monday's summary of last week: sales, then anything that needs the seller. */
export function renderWeekly(input: {
  appUrl: string;
  workspaceName: string;
  weekLabel: string;
  revenueMinor: number;
  orders: number;
  units: number;
  bestMarketplace: string | null;
  topSeller: string | null;
  /** Sales of a last unit, after which Mastore took the item off everywhere else. */
  lastUnitsSold: number;
  lowStock: { title: string; onHand: number }[];
  previousRevenueMinor: number;
  /** Marketplace names that no longer accept Mastore's sign-in. */
  disconnected?: string[];
  openProblems?: number;
  /** Updates a marketplace refused, waiting under Stopped updates. */
  stoppedUpdates?: number;
  returnsWaiting?: number;
  /** Items sold after they had sold out, last week. */
  oversells?: number;
  /** The plan includes the Sales page; without it the button opens the Dashboard. */
  salesPage?: boolean;
}): Rendered {
  const app = input.appUrl.replace(/\/$/, "");
  const money = (m: number) =>
    `£${(m / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pct =
    input.previousRevenueMinor > 0
      ? Math.round(((input.revenueMinor - input.previousRevenueMinor) / input.previousRevenueMinor) * 100)
      : null;
  const diff = pct === null ? "" : ` (${pct > 0 ? "+" : ""}${pct}% on the week before)`;
  const disconnected = input.disconnected ?? [];
  const blocks: Block[] = [{ p: `${input.workspaceName}, ${input.weekLabel}:` }];

  // What needs the seller comes first: it is the part they have to act on.
  const todo: string[] = [];
  if (disconnected.length > 0)
    todo.push(
      `${disconnected.join(" and ")} ${disconnected.length === 1 ? "needs" : "need"} reconnecting, so stock changes are not reaching ${disconnected.length === 1 ? "it" : "them"}. Reconnect on Marketplaces: ${app}/app/channels`,
    );
  if ((input.oversells ?? 0) > 0)
    todo.push(
      `${plural(input.oversells ?? 0, "item")} sold after selling out. Check those orders on Updates and refund any you cannot send: ${app}/app/sync#problems`,
    );
  if ((input.returnsWaiting ?? 0) > 0)
    todo.push(
      `${plural(input.returnsWaiting ?? 0, "return")} waiting for you to decide whether ${(input.returnsWaiting ?? 0) === 1 ? "it goes" : "they go"} back on sale: ${app}/app/returns`,
    );
  const otherProblems = Math.max(0, (input.openProblems ?? 0) - disconnected.length - (input.oversells ?? 0));
  if (otherProblems > 0) todo.push(`${plural(otherProblems, "other problem")} to look at on Updates: ${app}/app/sync`);
  if ((input.stoppedUpdates ?? 0) > 0)
    todo.push(
      `${plural(input.stoppedUpdates ?? 0, "update")} a marketplace refused. See what it said and retry under Stopped updates: ${app}/app/sync#attention`,
    );
  if (todo.length > 0) blocks.push({ p: "Needs you:" }, ...todo.map((t) => ({ p: `- ${t}` })));

  if (input.orders > 0) {
    blocks.push({
      p: `${money(input.revenueMinor)} in sales${diff}, ${plural(input.orders, "order")}, ${plural(input.units, "item")} sold.`,
    });
    if (input.bestMarketplace) blocks.push({ p: `Best marketplace: ${input.bestMarketplace}.` });
    if (input.topSeller) blocks.push({ p: `Top seller: ${input.topSeller}.` });
    if (input.lastUnitsSold > 0)
      blocks.push({
        p: `Oversells prevented: ${input.lastUnitsSold}. Each time, you sold your last one and Mastore took it off your other marketplaces before it could sell twice.`,
      });
  } else {
    blocks.push({ p: "No sales last week." });
  }
  if (input.lowStock.length > 0) {
    blocks.push({
      p: `Running low: ${input.lowStock.map((l) => `${l.title} (${l.onHand === 0 ? "sold out" : `${l.onHand} left`})`).join(", ")}.`,
    });
  }
  blocks.push(
    (todo.length > 0 && input.orders === 0) || input.salesPage === false
      ? { button: { label: "Open Mastore", href: `${app}/app` } }
      : { button: { label: "See your sales", href: `${app}/app/sales?days=7` } },
  );
  blocks.push({ p: `Don't want this email? Turn it off at ${app}/app/account#emails.` });
  const subject =
    input.orders > 0
      ? `Your week: ${money(input.revenueMinor)} across ${plural(input.orders, "order")}${todo.length ? `, ${plural(todo.length, "thing")} need${todo.length === 1 ? "s" : ""} you` : ""}`
      : `Your week: ${plural(todo.length, "thing")} need${todo.length === 1 ? "s" : ""} you`;
  return render(subject, blocks);
}

/**
 * An alert that needs the seller now: a shop that stopped accepting Mastore, or an item sold twice.
 * Sent once per problem (see src/jobs/alerts.ts).
 */
export function renderAlert(
  input:
    | { kind: "disconnected"; appUrl: string; workspaceName: string; marketplace: string; reconnectPath: string }
    | {
        kind: "oversell";
        appUrl: string;
        workspaceName: string;
        marketplace: string;
        productTitle: string | null;
        orderId: string | null;
      },
): Rendered {
  const app = input.appUrl.replace(/\/$/, "");
  if (input.kind === "disconnected") {
    return render(`${input.marketplace} needs reconnecting to Mastore`, [
      {
        p: `${input.marketplace} stopped accepting Mastore's sign-in for ${input.workspaceName}. Until you reconnect it, Mastore cannot send stock changes there or read new orders from it, so an item that sells elsewhere stays on sale on ${input.marketplace}.`,
      },
      { p: "Reconnecting takes a minute. Updates that could not be sent meanwhile go out straight after." },
      { button: { label: `Reconnect ${input.marketplace}`, href: `${app}${input.reconnectPath}` } },
    ]);
  }
  const item = input.productTitle ?? "an item";
  const order = input.orderId ? ` (order ${input.orderId})` : "";
  return render(`Sold when out of stock: ${item} on ${input.marketplace}`, [
    {
      p: `${input.marketplace} sold ${item}${order} after it had already sold out elsewhere. Mastore has set it to 0 on every marketplace so it cannot sell again.`,
    },
    {
      p: `What to do: if you cannot send it, message the buyer, then cancel and refund the order on ${input.marketplace}.`,
    },
    { button: { label: "See the problem in Mastore", href: `${app}/app/sync#problems` } },
  ]);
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
  input: { appUrl: string; workspaceName: string; why: string; stopsOn: Date; action: string },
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
      { button: { label: input.action, href: `${app}/app/billing` } },
    ]);
  }
  return render(`Mastore has stopped syncing ${input.workspaceName}`, [
    {
      p: "Stock is no longer kept in sync across your marketplaces. A sale on one no longer changes stock on the others, so check your stock before the same item sells twice.",
    },
    {
      p: `Your listings are exactly as they were. ${input.action} and Mastore catches up with the orders and stock changes it missed.`,
    },
    { button: { label: input.action, href: `${app}/app/billing` } },
  ]);
}

/** To a member removed because the workspace moved to a plan with fewer logins. Sent once, by enforcePlan. */
export function renderMemberRemoved(input: { workspaceName: string; planName: string }): Rendered {
  return render(`You no longer have access to ${input.workspaceName} on Mastore`, [
    {
      p: `${input.workspaceName} moved to the ${input.planName} plan, which has fewer team logins, so your login to it has been removed.`,
    },
    { p: "Nothing you did caused this. If you still need access, ask the workspace owner to invite you again." },
  ]);
}

/** Closing a workspace: "requested" when the owner asks, "closed" when the closure pass finishes. */
export function renderClosure(
  kind: "requested" | "closed",
  input: { appUrl: string; workspaceName: string; closesOn: Date },
): Rendered {
  const app = input.appUrl.replace(/\/$/, "");
  if (kind === "requested") {
    return render(`${input.workspaceName} will close on ${ukDate(input.closesOn)}`, [
      {
        p: `You asked to close ${input.workspaceName}. On ${ukDate(input.closesOn)} Mastore disconnects your marketplaces and closes the workspace.`,
      },
      {
        p: "Your subscription will not renew. Your listings on the marketplaces stay exactly as they are. Download your products, listings and sales from the Account page before then if you want a copy.",
      },
      { p: "Changed your mind? Cancel the closure on the Account page any time before then." },
      { button: { label: "Open the Account page", href: `${app}/app/account` } },
    ]);
  }
  return render(`${input.workspaceName} is closed`, [
    {
      p: `${input.workspaceName} is now closed. Your marketplaces are disconnected and Mastore has deleted the access they gave it. Your listings on the marketplaces are exactly as they were.`,
    },
    { p: "Thank you for using Mastore. If you ever want to come back, reply to this email." },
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
      { p: "Your answer decides what I build next." },
    ]);
  }
  if (kind.startsWith("payment_failed_") || kind.startsWith("payment_reminder_")) {
    const since = c.pastDueSince ?? new Date();
    const by = ukDate(graceEndsAt(since));
    const on = ukDate(since);
    if (kind.startsWith("payment_failed_")) {
      return render("A payment for Mastore failed", [
        {
          p: `Stripe could not take the payment for ${c.workspaceName} on ${on}. Mastore keeps working and your stock stays in sync in the meantime.`,
        },
        {
          p: `Update your card by ${by} to keep using Mastore. After that the app pauses, and sync stops ${SYNC_STOP_DAYS} days later.`,
        },
        { button: { label: "Update your card", href: `${app}/app/billing` } },
      ]);
    }
    return render("2 days left to update your card", [
      { p: `The payment for ${c.workspaceName} that failed on ${on} is still unpaid.` },
      { p: `Update your card by ${by} to keep using Mastore. Your listings stay exactly as they are either way.` },
      { button: { label: "Update your card", href: `${app}/app/billing` } },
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
