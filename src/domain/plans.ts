/**
 * Plans, their limits and what each one unlocks. Pure: no Stripe, no database.
 * Prices and limits are agreed in docs/master-plan.md section 3; change both together.
 */

export type PlanId = "starter" | "growth" | "pro";
export type Interval = "month" | "year";
export type Feature = "dashboard" | "assistants" | "team";

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  /** Pence. */
  readonly monthly: number;
  /** Pence, a year: two months free. */
  readonly yearly: number;
  /** Orders a calendar month (UK time). Null is unlimited. */
  readonly orderLimit: number | null;
  /** Logins, the owner included. */
  readonly seats: number;
  readonly features: readonly Feature[];
}

export const PLANS: Readonly<Record<PlanId, Plan>> = {
  starter: {
    id: "starter",
    name: "Starter",
    monthly: 2500,
    yearly: 25000,
    orderLimit: 150,
    seats: 1,
    features: ["dashboard"],
  },
  growth: {
    id: "growth",
    name: "Growth",
    monthly: 4900,
    yearly: 49000,
    orderLimit: 1000,
    seats: 1,
    features: ["dashboard", "assistants"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    monthly: 9900,
    yearly: 99000,
    orderLimit: null,
    seats: 5,
    features: ["dashboard", "assistants", "team"],
  },
};

export const PLAN_ORDER: readonly PlanId[] = ["starter", "growth", "pro"];

/** A trial without a subscription gets Growth, so sellers see the assistants as well as the Sales page. */
export const TRIAL_PLAN: PlanId = "growth";

/** Stripe price lookup keys: one per plan and interval. */
export function lookupKey(plan: PlanId, interval: Interval): string {
  return `mastore_${plan}_${interval === "month" ? "monthly" : "yearly"}`;
}

export function fromLookupKey(key: string | null | undefined): { plan: PlanId; interval: Interval } | null {
  const m = /^mastore_(starter|growth|pro)_(monthly|yearly)$/.exec(key ?? "");
  if (!m) return null;
  return { plan: m[1] as PlanId, interval: m[2] === "monthly" ? "month" : "year" };
}

export function isPlanId(v: unknown): v is PlanId {
  return v === "starter" || v === "growth" || v === "pro";
}

/** The plan that decides access right now. */
export function effectivePlan(input: { plan: PlanId; subscribed: boolean; exempt: boolean }): PlanId {
  if (input.exempt) return "pro";
  return input.subscribed ? input.plan : TRIAL_PLAN;
}

export function hasFeature(plan: PlanId, feature: Feature): boolean {
  return PLANS[plan].features.includes(feature);
}

/** The cheapest plan that includes a feature, for the upgrade prompt. */
export function planFor(feature: Feature): Plan {
  const id = PLAN_ORDER.find((p) => hasFeature(p, feature)) ?? "pro";
  return PLANS[id];
}

export type Usage =
  | { readonly kind: "ok"; readonly used: number; readonly limit: number | null }
  | { readonly kind: "near"; readonly used: number; readonly limit: number }
  | { readonly kind: "over"; readonly used: number; readonly limit: number; readonly next: Plan | null };

/** At 80% of the limit the seller is warned; over it they are asked to move up. Sync never stops. */
export function usage(plan: PlanId, ordersThisMonth: number): Usage {
  const limit = PLANS[plan].orderLimit;
  if (limit === null) return { kind: "ok", used: ordersThisMonth, limit: null };
  if (ordersThisMonth > limit) {
    const i = PLAN_ORDER.indexOf(plan);
    const nextId = PLAN_ORDER[i + 1];
    return { kind: "over", used: ordersThisMonth, limit, next: nextId ? PLANS[nextId] : null };
  }
  if (ordersThisMonth >= Math.ceil(limit * 0.8)) return { kind: "near", used: ordersThisMonth, limit };
  return { kind: "ok", used: ordersThisMonth, limit };
}

/** The smallest plan whose order limit covers a month of this many orders. */
export function planForOrders(orders: number): PlanId {
  return PLAN_ORDER.find((p) => {
    const l = PLANS[p].orderLimit;
    return l === null || orders <= l;
  }) as PlanId;
}

/**
 * Who loses a seat when a plan has fewer: members beyond the seats go newest first, then open
 * invites beyond what is left, newest first. The owner is never cut. Pure: enforcePlan applies it,
 * and the change page shows it before the seller confirms.
 */
export function seatCuts<M, I>(input: {
  seats: number;
  owners: number;
  /** Non-owner members, newest first. */
  members: readonly M[];
  /** Open invites, newest first. */
  invites: readonly I[];
}): { removed: M[]; invitesCancelled: I[] } {
  const free = Math.max(0, input.seats - input.owners);
  // Lists are newest first, so the cut is taken from the front: the longest-standing people stay.
  const removed = input.members.slice(0, Math.max(0, input.members.length - free));
  const left = Math.max(0, free - (input.members.length - removed.length));
  return { removed, invitesCancelled: input.invites.slice(0, Math.max(0, input.invites.length - left)) };
}

/**
 * What a downgrade takes away, said before the seller confirms. Empty when nothing is lost.
 * `removed` and `invitesCancelled` name who goes (from seatCuts); without them only a count is given.
 */
export function downgradeLosses(
  from: PlanId,
  to: PlanId,
  members: number,
  more: {
    removed?: readonly string[];
    invitesCancelled?: readonly string[];
    ordersThisMonth?: number;
  } = {},
): string[] {
  const out: string[] = [];
  const lost = PLANS[from].features.filter((f) => !PLANS[to].features.includes(f));
  if (lost.includes("dashboard")) out.push("The Sales page (revenue, orders, best sellers)");
  if (lost.includes("assistants")) out.push("Claude and ChatGPT: connected assistants are signed out");
  if (more.removed && more.removed.length > 0) {
    const n = more.removed.length;
    out.push(`Team logins: ${more.removed.join(", ")} ${n === 1 ? "loses" : "lose"} access`);
  } else if (!more.removed && members > PLANS[to].seats) {
    const extra = members - PLANS[to].seats;
    out.push(`Team logins: ${extra} member${extra === 1 ? "" : "s"} lose access`);
  }
  if (more.invitesCancelled && more.invitesCancelled.length > 0) {
    const n = more.invitesCancelled.length;
    out.push(`Open invite${n === 1 ? "" : "s"} to ${more.invitesCancelled.join(", ")} cancelled`);
  }
  const limit = PLANS[to].orderLimit;
  if (limit !== null && more.ordersThisMonth !== undefined && more.ordersThisMonth > limit) {
    out.push(
      `Orders: ${more.ordersThisMonth.toLocaleString("en-GB")} this month already, over ${PLANS[to].name}'s ${limit.toLocaleString("en-GB")}. Sync carries on, and you will be asked to move up`,
    );
  }
  return out;
}

/** "£25" or "£250". */
export function pounds(pence: number): string {
  return `£${(pence / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}`;
}

/** The first moment of the calendar month containing `now`, in UK time, as a UTC instant. */
export function monthStartUk(now: Date): Date {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year")?.value);
  const m = Number(parts.find((p) => p.type === "month")?.value);
  // Midnight UK on the 1st is 00:00 UTC in winter (GMT) and 23:00 UTC the day before in summer (BST).
  const utcMidnight = Date.UTC(y, m - 1, 1);
  const offsetH = ukOffsetHours(new Date(utcMidnight));
  return new Date(utcMidnight - offsetH * 3_600_000);
}

function ukOffsetHours(at: Date): number {
  const s = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  const m = /GMT([+-]\d+)?/.exec(s ?? "");
  return m?.[1] ? Number(m[1]) : 0;
}
