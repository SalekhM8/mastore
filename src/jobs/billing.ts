import type Stripe from "stripe";
import {
  applySubscription,
  findWorkspaceByCustomer,
  markStripeEventProcessed,
  recordStripeEvent,
  setStripeCustomer,
} from "@/db/billing";
import { logActivity } from "@/db/ops";
import { fromStripeStatus } from "@/domain/billing";
import { fromLookupKey } from "@/domain/plans";
import { withContext } from "@/lib/log";
import { enforceCurrentPlan } from "@/lib/operations/plan";
import { recordUsage } from "@/lib/usage";
import { runSyncStop } from "./sync-stop";

/**
 * Turns a verified Stripe event into workspace billing state. Idempotent on Stripe's event id.
 * Only subscription and payment events matter; everything else is recorded and ignored.
 */

function customerId(c: string | Stripe.Customer | Stripe.DeletedCustomer | null | undefined): string | null {
  if (!c) return null;
  return typeof c === "string" ? c : c.id;
}

function workspaceIdFrom(meta: Stripe.Metadata | null | undefined): string | null {
  const v = meta?.workspace_id;
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * Stores what a Stripe subscription says about its workspace. Also called straight after a first
 * checkout (app/billing/started), so a card-first seller is in before the webhook lands; the
 * webhook then applies the same state again, which changes nothing.
 */
export async function applyFromSubscription(sub: Stripe.Subscription, now: Date): Promise<string | null> {
  const customer = customerId(sub.customer);
  const wsFromMeta = workspaceIdFrom(sub.metadata);
  let workspaceId = wsFromMeta;
  if (!workspaceId && customer) workspaceId = (await findWorkspaceByCustomer(customer))?.id ?? null;
  if (!workspaceId) return null;
  if (customer) await setStripeCustomer(workspaceId, customer);
  const status = fromStripeStatus(sub.status);
  const plan = fromLookupKey(sub.items?.data?.[0]?.price?.lookup_key);
  await applySubscription({
    workspaceId,
    subscriptionId: status === "cancelled" ? null : sub.id,
    status,
    trialEndsAt: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
    now,
    plan,
  });
  // The plan that decides access now: a smaller plan chosen during the trial waits for the trial to end.
  if (plan && status !== "cancelled") await enforceCurrentPlan(workspaceId, now);
  return workspaceId;
}

export async function processStripeEvent(
  event: Stripe.Event,
  now = new Date(),
): Promise<{ handled: boolean; duplicate?: true }> {
  const log = withContext({ channel: "stripe", requestId: event.id });
  const fresh = await recordStripeEvent(event.id, event.type, event);
  if (!fresh) {
    log.info({ type: event.type }, "duplicate stripe event");
    return { handled: false, duplicate: true };
  }
  let handled = false;
  /** The workspace whose billing this event changed: its sync stop is reviewed straight away. */
  let touched: string | null = null;
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const workspaceId = workspaceIdFrom(session.metadata) ?? session.client_reference_id;
      const customer = customerId(session.customer);
      if (workspaceId && customer) {
        await setStripeCustomer(workspaceId, customer);
        await logActivity({
          workspaceId,
          message: "Card added. Your trial continues and billing starts when it ends.",
        });
        recordUsage({ workspaceId }, "card_added");
        handled = true;
      }
      break;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed": {
      const ws = await applyFromSubscription(event.data.object, now);
      if (ws) {
        handled = true;
        touched = ws;
        recordUsage({ workspaceId: ws }, "subscription_changed", { change: event.type.split(".").pop() ?? "" });
        if (event.type === "customer.subscription.deleted") {
          await logActivity({
            workspaceId: ws,
            level: "warn",
            message:
              "Subscription ended. Stock stays in sync for 7 more days, then sync stops until you choose a plan.",
          });
        }
      }
      break;
    }
    case "invoice.payment_failed": {
      const invoice = event.data.object;
      const customer = customerId(invoice.customer);
      const ws = customer ? await findWorkspaceByCustomer(customer) : null;
      if (ws) {
        await applySubscription({
          workspaceId: ws.id,
          subscriptionId: ws.stripe_subscription_id,
          status: "past_due",
          trialEndsAt: null,
          now,
        });
        await logActivity({
          workspaceId: ws.id,
          level: "warn",
          message: "A payment failed. Update your card on the Billing page to keep access.",
        });
        recordUsage({ workspaceId: ws.id }, "payment_failed");
        handled = true;
      }
      break;
    }
    case "invoice.paid": {
      const invoice = event.data.object;
      const customer = customerId(invoice.customer);
      const ws = customer ? await findWorkspaceByCustomer(customer) : null;
      if (ws?.stripe_subscription_id && ws.billing_status === "past_due") {
        await applySubscription({
          workspaceId: ws.id,
          subscriptionId: ws.stripe_subscription_id,
          status: "active",
          trialEndsAt: null,
          now,
        });
        handled = true;
        touched = ws.id;
      }
      break;
    }
    default:
      break;
  }
  // Paying again switches sync back on now, not at the next hourly pass.
  if (touched) await runSyncStop(now, touched);
  await markStripeEventProcessed(event.id);
  return { handled };
}
