"use server";

import { redirect } from "next/navigation";
import { getWorkspaceBilling, setStripeCustomer } from "@/db/billing";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { billingConfigured, stripe } from "@/lib/stripe";
import { requireWorkspace } from "@/lib/workspace";

const TRIAL_DAYS = 14;

function fail(message: string): never {
  redirect(`/app/billing?error=${encodeURIComponent(message)}`);
}

/** Finds or creates the Stripe customer for this workspace. The workspace id travels in metadata. */
async function customerFor(workspaceId: string, name: string, email: string | null): Promise<string> {
  const client = stripe();
  if (!client) fail("Billing is not configured.");
  const row = await getWorkspaceBilling(workspaceId);
  if (row?.stripe_customer_id) return row.stripe_customer_id;
  const customer = await client.customers.create({
    name,
    ...(email ? { email } : {}),
    metadata: { workspace_id: workspaceId },
  });
  await setStripeCustomer(workspaceId, customer.id);
  return customer.id;
}

/**
 * Card-required trial: Checkout collects the card now, the subscription starts in trial and the
 * first £50 is taken when the trial ends. The trial length is what is left of the workspace's own
 * 14 days, so starting checkout late does not restart the clock.
 */
export async function startCheckout(): Promise<void> {
  const { workspace, email, billing } = await requireWorkspace({ gate: false });
  if (!billingConfigured()) fail("Billing is not configured.");
  const client = stripe();
  const priceId = env().STRIPE_PRICE_ID;
  if (!client || !priceId) fail("Billing is not configured.");
  if (billing.subscriptionId && billing.status !== "cancelled") redirect("/app/billing");
  const log = withContext({ workspaceId: workspace.id, channel: "stripe" });
  const customer = await customerFor(workspace.id, workspace.name, email);
  const remainingMs = billing.trialEndsAt ? new Date(billing.trialEndsAt).getTime() - Date.now() : 0;
  const trialDays = Math.min(TRIAL_DAYS, Math.max(0, Math.ceil(remainingMs / 86_400_000)));
  const base = env().APP_URL;
  let url: string | null = null;
  try {
    const session = await client.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: workspace.id,
      line_items: [{ price: priceId, quantity: 1 }],
      payment_method_collection: "always",
      allow_promotion_codes: true,
      subscription_data: {
        metadata: { workspace_id: workspace.id },
        ...(trialDays >= 1 ? { trial_period_days: trialDays } : {}),
      },
      metadata: { workspace_id: workspace.id },
      success_url: `${base}/app/billing?done=1`,
      cancel_url: `${base}/app/billing`,
    });
    url = session.url;
  } catch (e) {
    log.error({ err: e }, "checkout session failed");
    fail("Stripe could not start checkout. Try again in a minute.");
  }
  if (!url) fail("Stripe did not return a checkout page.");
  redirect(url);
}

/** Stripe's hosted portal: update card, see invoices, cancel. */
export async function openPortal(): Promise<void> {
  const { workspace } = await requireWorkspace({ gate: false });
  const client = stripe();
  if (!client) fail("Billing is not configured.");
  const row = await getWorkspaceBilling(workspace.id);
  if (!row?.stripe_customer_id) fail("No billing account yet. Add a card first.");
  let url: string | null = null;
  try {
    const session = await client.billingPortal.sessions.create({
      customer: row.stripe_customer_id,
      return_url: `${env().APP_URL}/app/billing`,
    });
    url = session.url;
  } catch (e) {
    withContext({ workspaceId: workspace.id, channel: "stripe" }).error({ err: e }, "portal session failed");
    fail("Stripe could not open the billing portal. Try again in a minute.");
  }
  if (!url) fail("Stripe did not return the portal.");
  redirect(url);
}
