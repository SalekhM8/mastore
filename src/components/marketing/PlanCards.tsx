import type { ReactNode } from "react";
import { IconCheck } from "@/components/ui/icons";
import { type Interval, PLAN_ORDER, PLANS, type PlanId, pounds } from "@/domain/plans";

const POINTS: Record<PlanId, readonly string[]> = {
  starter: [
    "Up to 150 orders a month",
    "Every marketplace we support",
    "Publish once, stock synced everywhere",
    "Returns in one inbox",
    "Weekly sales email",
  ],
  growth: [
    "Up to 1,000 orders a month",
    "Everything in Starter",
    "Sales dashboard: revenue and best sellers by marketplace",
    "Run Mastore from Claude or ChatGPT",
  ],
  pro: ["Unlimited orders", "Everything in Growth", "5 team logins", "Priority support"],
};

/** The three plans side by side. The caller supplies each card's button. */
export function PlanCards({
  interval,
  highlight = "growth",
  current,
  action,
}: {
  interval: Interval;
  highlight?: PlanId | null;
  current?: PlanId | null;
  action: (plan: PlanId) => ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {PLAN_ORDER.map((id) => {
        const p = PLANS[id];
        const price = interval === "year" ? p.yearly : p.monthly;
        const isCurrent = current === id;
        return (
          <div
            key={id}
            className={`card flex flex-col p-7 ${id === highlight && !current ? "ring-2 ring-orange-600" : ""} ${isCurrent ? "ring-2 ring-ink" : ""}`}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="t-h4 text-ink">{p.name}</h3>
              {isCurrent ? (
                <span className="tag bg-ink text-white">Your plan</span>
              ) : id === highlight && !current ? (
                <span className="tag bg-orange-100 text-orange-600">Free for 14 days</span>
              ) : null}
            </div>
            <div className="mt-4 flex items-end gap-2">
              <span className="tnum text-[44px] leading-none font-semibold tracking-[-0.03em] text-orange-600">
                {pounds(price)}
              </span>
              <span className="mb-1 text-ink-2">{interval === "year" ? "a year" : "a month"}</span>
            </div>
            <p className="mt-1 t-small text-ink-2">
              {interval === "year" ? `${pounds(p.monthly)} a month if paid monthly` : `or ${pounds(p.yearly)} a year`}
            </p>
            <ul className="mt-6 flex-1 space-y-2.5 text-[15px] text-ink">
              {POINTS[id].map((t) => (
                <li key={t} className="flex gap-2">
                  <IconCheck size={18} className="mt-0.5 flex-none text-orange-600" />
                  {t}
                </li>
              ))}
            </ul>
            <div className="mt-7">{action(id)}</div>
          </div>
        );
      })}
    </div>
  );
}

/** Monthly / yearly switch as two links, so it works without JavaScript. */
export function IntervalSwitch({ interval, href }: { interval: Interval; href: (i: Interval) => string }) {
  const item = (i: Interval, label: ReactNode) => (
    <a
      href={href(i)}
      aria-current={interval === i ? "true" : undefined}
      className={`rounded-full px-4 py-2 t-small font-semibold transition-colors ${interval === i ? "bg-ink text-white" : "text-ink-2 hover:text-ink"}`}
    >
      {label}
    </a>
  );
  return (
    <div className="inline-flex rounded-full border border-line bg-surface p-1">
      {item("month", "Monthly")}
      {item("year", "Yearly · 2 months free")}
    </div>
  );
}
