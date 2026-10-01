import Stripe from "stripe";
import { env } from "./env";

let client: Stripe | undefined;

/** Stripe is optional in development. Callers treat null as "billing not configured". */
export function stripe(): Stripe | null {
  const key = env().STRIPE_SECRET_KEY;
  if (!key) return null;
  client ??= new Stripe(key, { typescript: true });
  return client;
}

export function billingConfigured(): boolean {
  const e = env();
  return Boolean(e.STRIPE_SECRET_KEY && e.STRIPE_PRICE_ID);
}
