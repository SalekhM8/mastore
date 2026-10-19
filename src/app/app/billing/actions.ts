"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { applySubscription, getWorkspaceBilling, setStripeCustomer } from "@/db/billing";
import { db } from "@/db/client";
import { logActivity } from "@/db/ops";
import { fromStripeStatus } from "@/domain/billing";
import { PLAN_ORDER, PLANS } from "@/domain/plans";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { enforcePlan } from "@/lib/operations/plan";
import { billingConfigured, priceIdFor, stripe } from "@/lib/stripe";
import { requireOwner } from "@/lib/workspace";

const TRIAL_DAYS = 14;

const Choice = z.object({
  plan: z.enum(["starter", "growth", "pro"]),
  interval: z.enum(["month", "year"]),
});

function fail(message: string): never {
  redirect(`/app/billing?error=${encodeURIComponent(message)}`);
}

function choiceFrom(formData: FormData) {
  const parsed = Choice.safeParse({ plan: formData.get("plan"), interval: formData.get("interval") });
  if (!parsed.success) fail("Choose a plan.");
  return parsed.data;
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
 * Starts a subscription on the chosen plan through Stripe Checkout. Whatever is left of the
 * workspace's own 14-day trial carries over, so choosing a plan early never shortens it and
 * choosing late never restarts it. Nothing is charged until the trial ends.
 */
export async function startCheckout(formData: FormData): Promise<void> {
  const { workspace, email, billing } = await requireOwner({ gate: false });
  const choice = choiceFrom(formData);
  if (!billingConfigured()) fail("Billing is not configured.");
  const client = stripe();
  const priceId = await priceIdFor(choice.plan, choice.interval);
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
      success_url: `${base}/app/billing?done=${choice.plan}`,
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

/**
 * Moves an existing subscription to another plan or interval. Upgrades are charged the difference
 * straight away; downgrades take effect now and the unused part is credited on the next invoice.
 * During a trial nothing is charged either way. The seller saw what a downgrade removes before
 * confirming (billing/change page).
 */
export async function changePlan(formData: FormData): Promise<void> {
  const { workspace, billing } = await requireOwner({ gate: false });
  const choice = choiceFrom(formData);
  const client = stripe();
  if (!client || !billing.subscriptionId) fail("Choose a plan first.");
  const priceId = await priceIdFor(choice.plan, choice.interval);
  if (!priceId) fail("Billing is not configured.");
  if (choice.plan === billing.plan && choice.interval === billing.interval) redirect("/app/billing");
  const log = withContext({ workspaceId: workspace.id, channel: "stripe" });
  const upgrade =
    PLAN_ORDER.indexOf(choice.plan) > PLAN_ORDER.indexOf(billing.plan) ||
    (choice.plan === billing.plan && choice.interval === "year");
  try {
    const sub = await client.subscriptions.retrieve(billing.subscriptionId);
    const item = sub.items.data[0];
    if (!item) fail("Your subscription has no plan on it. Contact support.");
    const updated = await client.subscriptions.update(sub.id, {
      items: [{ id: item.id, price: priceId }],
      proration_behavior: sub.status === "trialing" ? "none" : upgrade ? "always_invoice" : "create_prorations",
      metadata: { workspace_id: workspace.id },
    });
    await applySubscription({
      workspaceId: workspace.id,
      subscriptionId: updated.id,
      status: fromStripeStatus(updated.status),
      trialEndsAt: updated.trial_end ? new Date(updated.trial_end * 1000).toISOString() : null,
      now: new Date(),
      plan: choice,
    });
    await enforcePlan(workspace.id, choice.plan);
    await logActivity({
      workspaceId: workspace.id,
      message: `Plan changed to ${PLANS[choice.plan].name}, billed ${choice.interval === "year" ? "yearly" : "monthly"}.`,
    });
  } catch (e) {
    unstable_rethrow(e);
    log.error({ err: e }, "plan change failed");
    fail("Stripe could not change the plan. Nothing was changed. Try again in a minute.");
  }
  redirect(`/app/billing?changed=${choice.plan}`);
}

/** Stripe's hosted portal: update card, see invoices, cancel. */
export async function openPortal(): Promise<void> {
  const { workspace } = await requireOwner({ gate: false });
  const client = stripe();
  if (!client) fail("Billing is not configured.");
  const row = await getWorkspaceBilling(workspace.id);
  if (!row?.stripe_customer_id) fail("No billing account yet. Choose a plan first.");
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

/** Weekly sales email on or off. */
export async function setWeeklyEmail(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner({ gate: false });
  const on = formData.get("on") === "1";
  await db()`
    update public.workspaces set settings = settings || jsonb_build_object('weekly_email', ${on}::boolean)
    where id = ${workspace.id}`;
  redirect(
    `/app/billing?notice=${encodeURIComponent(on ? "Weekly sales email turned on." : "Weekly sales email turned off.")}#emails`,
  );
}
