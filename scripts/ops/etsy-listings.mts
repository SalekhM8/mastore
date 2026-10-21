/**
 * Ops: what Etsy reports for a connected shop's listings, by state.
 * Usage: tsx scripts/ops/etsy-listings.mts <accountId> [--delete-draft <listingId>]
 * --delete-draft removes one listing only if Etsy says it is a draft; anything else is refused.
 */
import { loadFreshAccount } from "@/jobs/credentials";
import { env } from "@/lib/env";

const id = process.argv[2] as string;
const flag = process.argv.indexOf("--delete-draft");
const draftId = flag > 0 ? process.argv[flag + 1] : undefined;
const loaded = await loadFreshAccount("etsy", id);
if (!loaded.ok) throw new Error(loaded.reason);
const e = env();
const shopId = loaded.context.externalAccountId;
const headers = {
  "x-api-key": `${e.ETSY_KEYSTRING}:${e.ETSY_SHARED_SECRET}`,
  Authorization: `Bearer ${loaded.context.credentials.accessToken}`,
};

if (draftId) {
  const r = await fetch(`https://api.etsy.com/v3/application/listings/${encodeURIComponent(draftId)}`, { headers });
  const l = (await r.json()) as { state?: string; title?: string; shop_id?: number };
  console.log("found", r.status, l.state, l.title);
  if (r.status === 404) process.exit(0);
  if (l.state !== "draft" || String(l.shop_id) !== shopId) throw new Error("not a draft in this shop: refusing");
  const d = await fetch(`https://api.etsy.com/v3/application/listings/${encodeURIComponent(draftId)}`, {
    method: "DELETE",
    headers,
  });
  console.log("delete", d.status);
  process.exit(0);
}

for (const state of ["active", "draft", "inactive", "sold_out", "expired"]) {
  const r = await fetch(`https://api.etsy.com/v3/application/shops/${shopId}/listings?state=${state}&limit=5`, {
    headers,
  });
  const j = (await r.json()) as {
    count?: number;
    results?: { listing_id: number; title: string; quantity: number; state: string }[];
    error?: string;
  };
  console.log(
    state,
    r.status,
    j.count ?? j.error,
    (j.results ?? []).map((l) => `${l.listing_id} ${l.title} q${l.quantity}`),
  );
}
process.exit(0);
