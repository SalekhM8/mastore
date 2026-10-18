// One-off: creates the Starter, Growth and Pro products and their monthly and yearly prices.
// The app finds prices by lookup key (mastore_<plan>_<monthly|yearly>), so nothing goes in env.
// Safe to run twice: existing lookup keys are left alone. Prices must match src/domain/plans.ts.
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set in .env.local");
  process.exit(1);
}
const stripe = new Stripe(key);

const PLANS = [
  { id: "starter", name: "Mastore Starter", monthly: 2500, yearly: 25000, blurb: "Up to 150 orders a month." },
  { id: "growth", name: "Mastore Growth", monthly: 4900, yearly: 49000, blurb: "Up to 1,000 orders a month." },
  { id: "pro", name: "Mastore Pro", monthly: 9900, yearly: 99000, blurb: "Unlimited orders and team logins." },
];

for (const plan of PLANS) {
  const keys = [`mastore_${plan.id}_monthly`, `mastore_${plan.id}_yearly`];
  const existing = await stripe.prices.list({ lookup_keys: keys, limit: 2, expand: ["data.product"] });
  const have = new Set(existing.data.map((p) => p.lookup_key));
  let productId = existing.data[0] ? existing.data[0].product.id : null;
  if (!productId) {
    const found = await stripe.products.search({ query: `metadata['mastore_plan']:'${plan.id}'` });
    productId =
      found.data[0]?.id ??
      (
        await stripe.products.create({
          name: plan.name,
          description: `Multi-channel listing and stock sync for UK sellers. ${plan.blurb}`,
          statement_descriptor: "MASTORE HQ",
          metadata: { mastore_plan: plan.id },
        })
      ).id;
  }
  for (const [interval, amount, lookup] of [
    ["month", plan.monthly, keys[0]],
    ["year", plan.yearly, keys[1]],
  ]) {
    if (have.has(lookup)) {
      console.log(`${lookup}: already exists`);
      continue;
    }
    const price = await stripe.prices.create({
      product: productId,
      currency: "gbp",
      unit_amount: amount,
      recurring: { interval },
      lookup_key: lookup,
      nickname: `${plan.name}, £${amount / 100} a ${interval}`,
    });
    console.log(`${lookup}: created ${price.id}`);
  }
}
