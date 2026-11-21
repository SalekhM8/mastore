import Link from "next/link";
import { switchWorkspace } from "@/app/app/team/actions";
import { ClearMessageParams } from "@/components/app/ClearMessageParams";
import { IntervalSwitch, PlanCards } from "@/components/marketing/PlanCards";
import { TrackEvent } from "@/components/tracking/Pixels";
import { Badge, Button, ButtonLink, Card, Notice, PageHeader } from "@/components/ui";
import { getWorkspaceBilling } from "@/db/billing";
import { ownerEmail } from "@/db/team";
import { memberCount, ordersThisMonth } from "@/db/usage";
import { accessFor, currentPlan, describe, syncStopsAt, trialRunning, ukDate } from "@/domain/billing";
import { downgradeLosses, type Interval, PLAN_ORDER, PLANS, TRIAL_PLAN, usage } from "@/domain/plans";
import { billingConfigured } from "@/lib/stripe";
import { myWorkspaces, requireWorkspace } from "@/lib/workspace";
import { openPortal, startCheckout } from "./actions";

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
  const interval: Interval = sp.interval === "year" ? "year" : (billing.interval ?? "month");
  const now = new Date();
  const row = await getWorkspaceBilling(workspace.id);
  const settings = row?.settings ?? {};
  const a = accessFor(billing, now, settings);
  const configured = billingConfigured();
  // The app only locks with billing switched on, so the notice shows exactly when the lock applies.
  // A new workspace that has not added its card yet: this page is its first step, not a lock.
  const cardFirst = configured && a.kind === "locked" && a.reason === "card_first";
  const locked = configured && a.kind === "locked" && !cardFirst;
  const plan = currentPlan(billing, now);
  const trial = trialRunning(billing, now);
  const orders = await ordersThisMonth(workspace.id, now);
  const u = usage(plan, orders);
  const subscribed = billing.subscriptionId !== null && billing.status !== "cancelled";
  const canChoose = configured && !billing.exempt && role === "owner";
  const owner = role === "owner";
  // A smaller plan chosen during the trial starts when the trial ends; say what goes then.
  const afterTrial =
    subscribed && trial && billing.trialEndsAt && PLAN_ORDER.indexOf(billing.plan) < PLAN_ORDER.indexOf(TRIAL_PLAN)
      ? {
          on: ukDate(new Date(billing.trialEndsAt)),
          losses: downgradeLosses(TRIAL_PLAN, billing.plan, await memberCount(workspace.id), {
            ordersThisMonth: orders,
          }),
        }
      : null;
  const trialEndsOn = trial && billing.trialEndsAt ? ukDate(new Date(billing.trialEndsAt)) : null;
  // Sync carries on for SYNC_STOP_DAYS after the app locks; say until when, or that it has stopped.
  const lockedSince =
    typeof settings.billing_locked_since === "string" ? new Date(settings.billing_locked_since) : null;
  const syncLine =
    "sync_stopped_at" in settings
      ? " Sync has stopped: a sale on one marketplace no longer changes stock on the others."
      : ` Stock stays in sync until ${ukDate(syncStopsAt(lockedSince ?? now))}, then sync stops.`;
  const lockedWhy =
    a.kind !== "locked"
      ? null
      : a.reason === "past_due"
        ? "A payment failed and the 7-day grace period has ended. Update your card to get back in."
        : a.reason === "paused"
          ? owner
            ? 'Your subscription is paused. Resume it with "Resume, update card or cancel" below to get back in.'
            : "Your subscription is paused."
          : billing.status === "cancelled"
            ? "Your subscription has ended. Choose a plan to get back in."
            : "Your trial has ended. Choose a plan to keep using Mastore.";

  // A member in a locked workspace: who to ask, and a way into any other workspace they belong to.
  const askOwner = !owner ? await ownerEmail(workspace.id) : null;
  const otherWorkspaces =
    !owner && locked
      ? (await myWorkspaces()).filter((w) => w.id !== workspace.id)
      : ([] as { id: string; name: string }[]);

  return (
    <div className="mx-auto max-w-5xl">
      {cardFirst ? (
        <PageHeader
          eyebrow="Last step"
          title="Start your 7 free days"
          description="7 days free. Card needed to start, nothing taken until day 8, cancel any time. Pick the plan that fits your orders; you can change it whenever you like."
        />
      ) : (
        <PageHeader
          eyebrow="Account"
          title="Billing"
          description="Pick the plan that fits your orders. Change or cancel any time."
        />
      )}
      <ClearMessageParams />
      {done ? <TrackEvent name="plan_chosen" /> : null}
      {/* Straight from the welcome (not each time the app sends a card-first seller back here): the sign-up. */}
      {cardFirst && sp.welcome === "1" ? <TrackEvent name="signup" /> : null}
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? (
        <Notice>
          {PLANS[done as keyof typeof PLANS]?.name ?? "Plan"} chosen.{" "}
          {trialEndsOn
            ? `Nothing is charged until your trial ends on ${trialEndsOn}.`
            : "Stripe takes the first payment now; the receipt is under Card, invoices and cancellation."}
        </Notice>
      ) : null}
      {notice ? <Notice>{notice}</Notice> : null}
      {changed ? (
        <Notice>
          {trialEndsOn &&
          changed in PLANS &&
          PLAN_ORDER.indexOf(changed as keyof typeof PLANS) < PLAN_ORDER.indexOf(TRIAL_PLAN)
            ? `${PLANS[changed as keyof typeof PLANS]?.name ?? "Your new plan"} starts when your trial ends on ${trialEndsOn}. Until then you keep ${PLANS[TRIAL_PLAN].name}.`
            : `You are now on ${PLANS[changed as keyof typeof PLANS]?.name ?? "your new plan"}.`}
        </Notice>
      ) : null}
      {locked && lockedWhy ? (
        <Notice kind="error">
          {lockedWhy}
          {configured ? syncLine : ""} Your listings are exactly as they were.
          {owner
            ? ""
            : ` Only the workspace owner can change billing: ask ${askOwner ?? "them"} to ${
                a.kind === "locked" && a.reason === "past_due"
                  ? "update the card"
                  : a.kind === "locked" && a.reason === "paused"
                    ? "resume the subscription"
                    : "choose a plan"
              }.`}
        </Notice>
      ) : null}
      {otherWorkspaces.length > 0 ? (
        <Card className="mb-6">
          <p className="text-[15px] text-ink">You also belong to:</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {otherWorkspaces.map((w) => (
              <form key={w.id} action={switchWorkspace}>
                <input type="hidden" name="workspaceId" value={w.id} />
                <Button type="submit" tone="secondary" size="sm">
                  Switch to {w.name}
                </Button>
              </form>
            ))}
          </div>
        </Card>
      ) : null}

      {cardFirst ? null : (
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
              {afterTrial ? (
                <p className="mt-2 text-sm text-ink">
                  Your trial runs on {PLANS[TRIAL_PLAN].name} until {afterTrial.on}; then you move to{" "}
                  {PLANS[billing.plan].name}
                  {afterTrial.losses.length > 0
                    ? `: you'll lose ${afterTrial.losses.map((l) => l.replace(/^The /, "the ")).join("; ")}.`
                    : "."}
                </p>
              ) : null}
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
          {configured && row?.stripe_customer_id && owner ? (
            <form action={openPortal} className="mt-6">
              <Button type="submit" tone={billing.status === "paused" ? "primary" : "tertiary"}>
                {billing.status === "paused" ? "Resume, update card or cancel" : "Card, invoices and cancellation"}
              </Button>
            </form>
          ) : null}
          {!owner ? (
            <p className="mt-4 t-small text-ink-2">
              Only the workspace owner{askOwner ? ` (${askOwner})` : ""} can change billing.
            </p>
          ) : null}
        </Card>
      )}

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
              {cardFirst
                ? "7 days free. Card needed to start, nothing taken until day 8, cancel any time."
                : trialEndsOn
                  ? `Whatever is left of your 14-day trial carries over: you keep ${PLANS[TRIAL_PLAN].name}'s features until ${trialEndsOn}, and nothing is charged until then.`
                  : "Stripe takes the first payment when you confirm."}
            </p>
          ) : null}
        </section>
      ) : null}

      {owner ? (
        <p id="emails" className="mt-10 t-small text-ink-2">
          Turn the weekly sales email on or off on the{" "}
          <Link href="/app/account#emails" className="font-semibold text-orange-600 hover:underline">
            Account page
          </Link>
          .
        </p>
      ) : null}

      <p className="mt-8 t-small text-ink-2">
        Payments are handled by Stripe. Mastore never sees your card number. Invoices are in the Stripe portal.
      </p>
    </div>
  );
}
