import type Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getWorkspaceBilling } from "@/db/billing";
import { processStripeEvent } from "@/jobs/billing";
import { createUser, createWorkspaceFor, sql } from "./setup";

/** Stripe events against real Postgres: idempotent on event id, workspace state follows the subscription. */

let ws: string;
const NOW = new Date("2026-10-01T12:00:00.000Z");

function event(id: string, type: string, object: Record<string, unknown>): Stripe.Event {
  return {
    id,
    type,
    data: { object },
    created: Math.floor(NOW.getTime() / 1000),
    object: "event",
    api_version: null,
    livemode: false,
    pending_webhooks: 0,
    request: null,
  } as unknown as Stripe.Event;
}

beforeAll(async () => {
  ws = await createWorkspaceFor(await createUser());
});
afterAll(async () => {
  await sql.end();
});

describe("stripe events", () => {
  it("checkout completion stores the customer; a subscription event sets trialing with the card", async () => {
    const r1 = await processStripeEvent(
      event("evt_1", "checkout.session.completed", {
        customer: "cus_123",
        client_reference_id: ws,
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r1).toEqual({ handled: true });
    const trialEnd = Math.floor(NOW.getTime() / 1000) + 10 * 86400;
    const r2 = await processStripeEvent(
      event("evt_2", "customer.subscription.created", {
        id: "sub_1",
        customer: "cus_123",
        status: "trialing",
        trial_end: trialEnd,
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r2).toEqual({ handled: true });
    const row = await getWorkspaceBilling(ws);
    expect(row?.stripe_customer_id).toBe("cus_123");
    expect(row?.stripe_subscription_id).toBe("sub_1");
    expect(row?.billing_status).toBe("trialing");
    expect(row?.trial_ends_at?.toISOString()).toBe(new Date(trialEnd * 1000).toISOString());
  });

  it("the same event id is applied once", async () => {
    const r = await processStripeEvent(
      event("evt_2", "customer.subscription.created", {
        id: "sub_1",
        customer: "cus_123",
        status: "trialing",
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r).toEqual({ handled: false, duplicate: true });
    const [{ count }] = await sql<{ count: string }[]>`select count(*) from public.stripe_events where id = 'evt_2'`;
    expect(Number(count)).toBe(1);
  });

  it("payment failure goes past_due with a timestamp; paid invoice restores active; cancellation clears the subscription", async () => {
    await processStripeEvent(event("evt_3", "invoice.payment_failed", { customer: "cus_123" }), NOW);
    let row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("past_due");
    expect(row?.settings.billing_past_due_since).toBe(NOW.toISOString());
    await processStripeEvent(event("evt_4", "invoice.paid", { customer: "cus_123" }), NOW);
    row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("active");
    expect(row?.settings.billing_past_due_since).toBeNull();
    await processStripeEvent(
      event("evt_5", "customer.subscription.deleted", { id: "sub_1", customer: "cus_123", status: "canceled" }),
      NOW,
    );
    row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("cancelled");
    expect(row?.stripe_subscription_id).toBeNull();
  });

  it("events for unknown customers are recorded and ignored", async () => {
    const r = await processStripeEvent(
      event("evt_6", "customer.subscription.updated", { id: "sub_x", customer: "cus_nobody", status: "active" }),
      NOW,
    );
    expect(r).toEqual({ handled: false });
  });
});
