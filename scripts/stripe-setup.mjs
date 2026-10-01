// One-off: creates the Mastore HQ product and the £50/month price. Prints the price id to put in
// STRIPE_PRICE_ID. Safe to run twice: it finds the existing product by its lookup key first.
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set in .env.local");
  process.exit(1);
}
const stripe = new Stripe(key);
const LOOKUP = "mastore_hq_monthly_50";

const existing = await stripe.prices.list({ lookup_keys: [LOOKUP], limit: 1 });
if (existing.data[0]) {
  console.log(`STRIPE_PRICE_ID=${existing.data[0].id}`);
  process.exit(0);
}
const product = await stripe.products.create({
  name: "Mastore HQ",
  description: "Multi-channel inventory and listing sync for UK sellers. Every channel, one price.",
  statement_descriptor: "MASTORE HQ",
});
const price = await stripe.prices.create({
  product: product.id,
  currency: "gbp",
  unit_amount: 5000,
  recurring: { interval: "month" },
  lookup_key: LOOKUP,
  nickname: "£50 a month",
});
console.log(`STRIPE_PRICE_ID=${price.id}`);
