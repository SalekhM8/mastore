import { Badge, Button, Card, Notice, PageHeader } from "@/components/ui";
import { access, describe } from "@/domain/billing";
import { billingConfigured } from "@/lib/stripe";
import { requireWorkspace } from "@/lib/workspace";
import { openPortal, startCheckout } from "./actions";

const TONE: Record<string, "ok" | "warn" | "bad" | "neutral"> = {
  trialing: "neutral",
  active: "ok",
  past_due: "warn",
  cancelled: "bad",
  paused: "warn",
};

export default async function BillingPage(props: PageProps<"/app/billing">) {
  const { billing } = await requireWorkspace({ gate: false });
  const sp = await props.searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const done = sp.done === "1";
  const locked = sp.locked === "1";
  const now = new Date();
  const a = access(billing, now);
  const configured = billingConfigured();
  const hasCustomerFlow = configured && !billing.exempt;
  const showCheckout =
    hasCustomerFlow &&
    (a.kind === "needs_card" || (a.kind === "locked" && (a.reason === "trial_over" || a.reason === "cancelled")));
  const showPortal = hasCustomerFlow && billing.subscriptionId !== null;

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader
        eyebrow="Account"
        title="Billing"
        description="£50 a month. Every channel, every listing. Cancel any time."
      />
      {error ? <Notice kind="error">{error}</Notice> : null}
      {done ? <Notice>Card saved. Nothing is charged until your trial ends.</Notice> : null}
      {locked ? (
        <Notice kind="error">
          {a.kind === "locked" && a.reason === "past_due"
            ? "A payment failed and the grace period has ended. Update your card to get back in."
            : a.kind === "locked" && a.reason === "paused"
              ? "Your subscription is paused. Resume it to get back in."
              : "Your trial has ended. Add a card to keep using Mastore."}
        </Notice>
      ) : null}
      <Card strong>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-sm text-ink-muted">Plan</div>
            <div className="font-display text-2xl text-naval">Mastore HQ</div>
          </div>
          <Badge tone={billing.exempt ? "ok" : (TONE[billing.status] ?? "neutral")}>
            {billing.exempt ? "Founding" : billing.status.replace("_", " ")}
          </Badge>
        </div>
        <p className="mt-4 text-sm text-ink">{describe(billing, now)}</p>
        {!configured ? (
          <p className="mt-4 text-xs text-ink-muted">Billing is not switched on in this environment.</p>
        ) : null}
        <div className="mt-6 flex flex-wrap gap-3">
          {showCheckout ? (
            <form action={startCheckout}>
              <Button type="submit">
                {billing.status === "cancelled" || a.kind === "locked" ? "Subscribe, £50 a month" : "Add a card"}
              </Button>
            </form>
          ) : null}
          {showPortal ? (
            <form action={openPortal}>
              <Button type="submit" tone="ghost">
                Manage card, invoices and cancellation
              </Button>
            </form>
          ) : null}
        </div>
      </Card>
      <p className="mt-6 text-xs text-ink-muted">
        Payments are handled by Stripe. Mastore never sees your card number. VAT invoices are available in the portal.
      </p>
    </div>
  );
}
