import { processStripeEvent } from "@/jobs/billing";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { stripe } from "@/lib/stripe";

/**
 * Stripe webhook. Signature is verified here because Stripe's SDK needs the raw body and the
 * signing secret together; the event is then applied synchronously and idempotently.
 * This static route takes precedence over the [channel] route for /api/webhooks/stripe.
 */
export async function POST(request: Request): Promise<Response> {
  const log = withContext({ channel: "stripe" });
  const client = stripe();
  const secret = env().STRIPE_WEBHOOK_SECRET;
  if (!client || !secret) return new Response("billing not configured", { status: 503 });
  const signature = request.headers.get("stripe-signature");
  if (!signature) return new Response("missing signature", { status: 400 });
  const body = await request.text();
  let event: ReturnType<typeof client.webhooks.constructEvent>;
  try {
    event = client.webhooks.constructEvent(body, signature, secret);
  } catch (e) {
    log.warn({ err: e instanceof Error ? e.message : "bad signature" }, "stripe signature rejected");
    return new Response("invalid signature", { status: 400 });
  }
  try {
    const r = await processStripeEvent(event);
    log.info({ type: event.type, handled: r.handled, duplicate: r.duplicate ?? false }, "stripe event");
    return new Response(null, { status: 200 });
  } catch (e) {
    log.error({ err: e, type: event.type }, "stripe event failed");
    return new Response("try again", { status: 500 });
  }
}
