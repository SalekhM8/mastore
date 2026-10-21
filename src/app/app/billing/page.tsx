import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { IntervalSwitch, PlanCards } from "@/components/marketing/PlanCards";
import { TrackEvent } from "@/components/tracking/Pixels";
import { Badge, Button, ButtonLink, Card, Notice, PageHeader } from "@/components/ui";
import { getWorkspaceBilling } from "@/db/billing";
import { ordersThisMonth } from "@/db/usage";
import { access, currentPlan, describe, syncStopsAt } from "@/domain/billing";
import { type Interval, PLANS, usage } from "@/domain/plans";
import { billingConfigured } from "@/lib/stripe";
import { requireWorkspace } from "@/lib/workspace";
import { openPortal, setWeeklyEmail, startCheckout } from "./actions";

const TONE: Record<string, "ok" | "warn" | "bad" | "neutral"> = {
  trialing: "neutral",
  active: "ok",
  past_due: "warn",
  cancelled: "bad",
  paused: "warn",
};

export default async function BillingPage(props: PageProps<"/app/billing">) {
  const { workspace, billing, role } = await requireWorkspace({ gate: false });
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const done = typeof sp.done === "string" ? sp.done : null;
  const changed = typeof sp.changed === "string" ? sp.changed : null;
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const locked = sp.locked === "1";
  const interval: Interval = sp.interval === "year" ? "year" : (billing.interval ?? "month");
  const now = new Date();
  const settings = (await getWorkspaceBilling(workspace.id))?.settings ?? {};
  const pastDueSince = typeof settings.billing_past_due_since === "string" ? settings.billing_past_due_since : null;
  const a = access(billing, now, pastDueSince ? new Date(pastDueSince) : null);
  const configured = billingConfigured();
  const plan = currentPlan(billing);
  const orders = await ordersThisMonth(workspace.id, now);
  const u = usage(plan, orders);
  const subscribed = billing.subscriptionId !== null && billing.status !== "cancelled";
  const canChoose = configured && !billing.exempt && role === "owner";
  const weeklyOn = settings.weekly_email !== false;
  // Sync carries on for SYNC_STOP_DAYS after the app locks; say until when, or that it has stopped.
  const lockedSince =
    typeof settings.billing_locked_since === "string" ? new Date(settings.billing_locked_since) : null;
  const syncLine =
    "sync_stopped_at" in settings
      ? " Sync has stopped: a sale on one marketplace no longer changes stock on the others."
      : ` Stock stays in sync until ${syncStopsAt(lockedSince ?? now).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" })}, then sync stops.`;
  const lockedWhy =
    a.kind !== "locked"
      ? null
      : a.reason === "past_due"
        ? "A payment failed and the 7-day grace period has ended. Update your card to get back in."
        : a.reason === "paused"
          ? "Your subscription is paused. Resume it to get back in."
          : billing.status === "cancelled"
            ? "Your subscription has ended. Choose a plan to get back in."
            : "Your trial has ended. Choose a plan to keep using Mastore.";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        eyebrow="Account"
        title="Billing"
        description="Pick the plan that fits your orders. Change or cancel any time."
      />
      <ClearMessageParams />
      {done ? <TrackEvent name="plan_chosen" /> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice>
          {PLANS[done as keyof typeof PLANS]?.name ?? "Plan"} chosen. Nothing is charged until your trial ends.
        </Notice>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {changed ? (
        <Notice>You are now on {PLANS[changed as keyof typeof PLANS]?.name ?? "your new plan"}.</Notice>
      ) : null}
      {locked && lockedWhy ? (
        <Notice kind="error">
          {lockedWhy}
          {configured ? syncLine : ""} Your listings are exactly as they were.
          {role === "owner" ? "" : " Only the workspace owner can choose a plan: ask them to sign in here."}
        </Notice>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-sm text-ink-2">Plan</div>
            <div className="t-h4 text-ink">
              {billing.exempt
                ? "Founding account"
                : subscribed
                  ? PLANS[billing.plan].name
                  : `${PLANS[plan].name} trial`}
            </div>
            <p className="mt-2 text-sm text-ink">{describe(billing, now)}</p>
          </div>
          <Badge tone={billing.exempt ? "ok" : (TONE[billing.status] ?? "neutral")}>
            {billing.exempt
              ? "Founding"
              : ({
                  trialing: "Trial",
                  active: "Active",
                  past_due: "Payment failed",
                  cancelled: "Cancelled",
                  paused: "Paused",
                }[billing.status] ?? billing.status)}
          </Badge>
        </div>
        <div className="mt-6">
          <div className="flex justify-between t-small text-ink-2">
            <span>Orders this month</span>
            <span className="tnum">
              {u.used}
              {u.limit !== null ? ` of ${u.limit.toLocaleString("en-GB")}` : ""}
            </span>
          </div>
          {u.limit !== null ? (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-sunk">
              <div
                className={`h-full rounded-full ${u.kind === "over" ? "bg-bad" : u.kind === "near" ? "bg-orange-600" : "bg-ok"}`}
                style={{ width: `${Math.min(100, Math.round((u.used / u.limit) * 100))}%` }}
              />
            </div>
          ) : null}
          {u.kind === "over" ? (
            <p className="mt-2 t-small text-ink">
              You are over this plan's limit. Sync carries on as normal; please move to{" "}
              {u.next ? u.next.name : "a bigger plan"} below.
            </p>
          ) : null}
        </div>
        {!configured ? (
          <p className="mt-4 t-small text-ink-2">Billing is not switched on in this environment.</p>
        ) : null}
        {configured && subscribed && role === "owner" ? (
          <form action={openPortal} className="mt-6">
            <Button type="submit" tone="tertiary">
              Card, invoices and cancellation
            </Button>
          </form>
        ) : null}
        {role !== "owner" ? (
          <p className="mt-4 t-small text-ink-2">Only the workspace owner can change billing.</p>
        ) : null}
      </Card>

      {canChoose ? (
        <section className="mt-10">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <h2 className="t-h4 text-ink">{subscribed ? "Change plan" : "Choose your plan"}</h2>
            <IntervalSwitch interval={interval} href={(i) => `/app/billing?interval=${i}`} />
          </div>
          <PlanCards
            interval={interval}
            highlight={null}
            current={subscribed && billing.interval === interval ? billing.plan : null}
            action={(id) =>
              subscribed ? (
                billing.plan === id && billing.interval === interval ? (
                  <Button type="button" tone="secondary" className="w-full" disabled>
                    Current plan
                  </Button>
                ) : (
                  <ButtonLink
                    href={`/app/billing/change?plan=${id}&interval=${interval}`}
                    tone="secondary"
                    className="w-full"
                  >
                    Switch to {PLANS[id].name}
                  </ButtonLink>
                )
              ) : (
                <form action={startCheckout}>
                  <input type="hidden" name="plan" value={id} />
                  <input type="hidden" name="interval" value={interval} />
                  <Button type="submit" tone={id === "growth" ? "primary" : "secondary"} className="w-full">
                    Choose {PLANS[id].name}
                  </Button>
                </form>
              )
            }
          />
          {!subscribed ? (
            <p className="mt-4 t-small text-ink-2">
              Whatever is left of your 14-day trial carries over. Nothing is charged until it ends.
            </p>
          ) : null}
        </section>
      ) : null}

      {role === "owner" ? (
        <div id="emails" className="card mt-10 flex flex-wrap items-center justify-between gap-4 p-6">
          <div>
            <h2 className="text-[17px] font-semibold text-ink">Weekly sales email</h2>
            <p className="mt-1 text-ink-2">
              Every Monday at 8am: last week's sales, best marketplace, oversells prevented and anything running low.
            </p>
          </div>
          <form action={setWeeklyEmail}>
            <input type="hidden" name="on" value={weeklyOn ? "0" : "1"} />
            <Button type="submit" tone="secondary" size="sm">
              {weeklyOn ? "Turn off" : "Turn on"}
            </Button>
          </form>
        </div>
      ) : null}

      <p className="mt-8 t-small text-ink-2">
        Payments are handled by Stripe. Mastore never sees your card number. Invoices are in the Stripe portal.
      </p>
    </div>
  );
}
