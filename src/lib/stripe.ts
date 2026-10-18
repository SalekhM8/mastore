import Stripe from "stripe";
import { type Interval, lookupKey, type PlanId } from "@/domain/plans";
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
  return Boolean(env().STRIPE_SECRET_KEY);
}

const priceIds = new Map<string, string>();

/** The Stripe price id for a plan, found by its lookup key (made by `pnpm stripe:setup`). */
export async function priceIdFor(plan: PlanId, interval: Interval): Promise<string | null> {
  const key = lookupKey(plan, interval);
  const cached = priceIds.get(key);
  if (cached) return cached;
  const s = stripe();
  if (!s) return null;
  const res = await s.prices.list({ lookup_keys: [key], active: true, limit: 1 });
  const id = res.data[0]?.id ?? null;
  if (id) priceIds.set(key, id);
  return id;
}
