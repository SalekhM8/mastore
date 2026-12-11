// Production smoke check: the live site serves the expected commit, key pages load, and Stripe can
// open a subscription checkout. Exits non-zero on the first failure. Run: BASE_URL=... node scripts/smoke.mjs
const base = (process.env.BASE_URL ?? "https://mastorehq.com").replace(/\/$/, "");
const expected = process.env.EXPECTED_SHA || null;
const stripeKey = process.env.STRIPE_SMOKE_KEY || null;
let failed = false;
const ok = (m) => console.log(`ok   ${m}`);
const bad = (m) => {
  failed = true;
  console.log(`FAIL ${m}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. The new deploy is the one answering (aliases can lag a few seconds).
if (expected) {
  let sha = null;
  for (let i = 0; i < 18 && sha !== expected; i++) {
    sha = (await (await fetch(`${base}/api/version`, { cache: "no-store" })).json().catch(() => ({}))).sha ?? null;
    if (sha !== expected) await sleep(10_000);
  }
  sha === expected ? ok(`serving ${expected.slice(0, 7)}`) : bad(`serving ${sha?.slice(0, 7)}, expected ${expected.slice(0, 7)}`);
}

// 2. Public pages load and the app sends signed-out visitors to sign in rather than erroring.
for (const path of ["/", "/pricing", "/signup", "/terms", "/privacy"]) {
  const r = await fetch(base + path, { redirect: "manual" });
  r.status === 200 ? ok(`${path} 200`) : bad(`${path} ${r.status}`);
}
{
  const r = await fetch(`${base}/app`, { redirect: "manual" });
  r.status >= 300 && r.status < 400 ? ok(`/app redirects signed-out visitors (${r.status})`) : bad(`/app ${r.status}`);
}

// 3. Stripe opens a checkout page for a plan, as the Billing page does. Nothing is charged: the
//    session is expired straight away and the throwaway customer deleted.
if (stripeKey) {
  const api = async (method, path, body) => {
    const r = await fetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: body ? new URLSearchParams(body) : undefined,
    });
    return r.json();
  };
  const price = (await api("GET", "prices?lookup_keys[]=mastore_starter_monthly&active=true")).data?.[0];
  if (!price) bad("Stripe price mastore_starter_monthly not found");
  else {
    const customer = await api("POST", "customers", { name: "Smoke check", "metadata[smoke]": "true" });
    const session = await api("POST", "checkout/sessions", {
      mode: "subscription",
      customer: customer.id,
      "line_items[0][price]": price.id,
      "line_items[0][quantity]": "1",
      payment_method_collection: "always",
      "subscription_data[trial_period_days]": "7",
      success_url: `${base}/app/billing/started?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/app/billing?start=1`,
    });
    session.url ? ok("Stripe checkout opens") : bad(`Stripe checkout: ${session.error?.message ?? "no url"}`);
    if (session.id) await api("POST", `checkout/sessions/${session.id}/expire`);
    if (customer.id) await api("DELETE", `customers/${customer.id}`);
  }
} else {
  console.log("skip Stripe checkout (STRIPE_SMOKE_KEY not set)");
}

process.exit(failed ? 1 : 0);
