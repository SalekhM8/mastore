import type Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getWorkspaceBilling } from "@/db/billing";
import { processStripeEvent } from "@/jobs/billing";
import { createUser, createWorkspaceFor, sql } from "./setup";

/** Stripe events against real Postgres: idempotent on event id, workspace state follows the subscription. */

let ws: string;
let cus: string;
let sub: string;
const NOW = new Date("2026-10-01T12:00:00.000Z");
/** Event ids are the idempotency key, and the local database keeps them between runs. */
const RUN = Math.random().toString(36).slice(2, 8);
const id = (n: number) => `evt_${RUN}_${n}`;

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
  cus = `cus_${RUN}`;
  sub = `sub_${RUN}`;
});
afterAll(async () => {
  await sql.end();
});

describe("stripe events", () => {
  it("checkout completion stores the customer; a subscription event sets trialing with the card", async () => {
    const r1 = await processStripeEvent(
      event(id(1), "checkout.session.completed", {
        customer: cus,
        client_reference_id: ws,
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r1).toEqual({ handled: true });
    const trialEnd = Math.floor(NOW.getTime() / 1000) + 10 * 86400;
    const r2 = await processStripeEvent(
      event(id(2), "customer.subscription.created", {
        id: sub,
        customer: cus,
        status: "trialing",
        trial_end: trialEnd,
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r2).toEqual({ handled: true });
    const row = await getWorkspaceBilling(ws);
    expect(row?.stripe_customer_id).toBe(cus);
    expect(row?.stripe_subscription_id).toBe(sub);
    expect(row?.billing_status).toBe("trialing");
    expect(row?.trial_ends_at?.toISOString()).toBe(new Date(trialEnd * 1000).toISOString());
  });

  it("the same event id is applied once", async () => {
    const r = await processStripeEvent(
      event(id(2), "customer.subscription.created", {
        id: sub,
        customer: cus,
        status: "trialing",
        metadata: { workspace_id: ws },
      }),
      NOW,
    );
    expect(r).toEqual({ handled: false, duplicate: true });
    const [{ count }] = await sql<{ count: string }[]>`select count(*) from public.stripe_events where id = ${id(2)}`;
    expect(Number(count)).toBe(1);
  });

  it("payment failure goes past_due with a timestamp; paid invoice restores active; cancellation clears the subscription", async () => {
    await processStripeEvent(event(id(3), "invoice.payment_failed", { customer: cus }), NOW);
    let row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("past_due");
    expect(row?.settings.billing_past_due_since).toBe(NOW.toISOString());
    await processStripeEvent(event(id(4), "invoice.paid", { customer: cus }), NOW);
    row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("active");
    expect(row?.settings.billing_past_due_since).toBeNull();
    await processStripeEvent(
      event(id(5), "customer.subscription.deleted", { id: sub, customer: cus, status: "canceled" }),
      NOW,
    );
    row = await getWorkspaceBilling(ws);
    expect(row?.billing_status).toBe("cancelled");
    expect(row?.stripe_subscription_id).toBeNull();
  });

  it("events for unknown customers are recorded and ignored", async () => {
    const r = await processStripeEvent(
      event(id(6), "customer.subscription.updated", { id: "sub_x", customer: "cus_nobody", status: "active" }),
      NOW,
    );
    expect(r).toEqual({ handled: false });
  });
});
