/** Ops: what Etsy reports for a connected shop's listings, by state. Usage: tsx scripts/ops/etsy-listings.mts <accountId> */
import { loadFreshAccount } from "@/jobs/credentials";
import { env } from "@/lib/env";

const id = process.argv[2] as string;
const loaded = await loadFreshAccount("etsy", id);
if (!loaded.ok) throw new Error(loaded.reason);
const e = env();
const shopId = loaded.context.externalAccountId;
for (const state of ["active", "draft", "inactive", "sold_out", "expired"]) {
  const r = await fetch(`https://api.etsy.com/v3/application/shops/${shopId}/listings?state=${state}&limit=5`, {
    headers: {
      "x-api-key": `${e.ETSY_KEYSTRING}:${e.ETSY_SHARED_SECRET}`,
      Authorization: `Bearer ${loaded.context.credentials.accessToken}`,
    },
  });
  const j = (await r.json()) as { count?: number; results?: { listing_id: number; title: string; quantity: number; state: string }[]; error?: string };
  console.log(state, r.status, j.count ?? j.error, (j.results ?? []).map((l) => `${l.listing_id} ${l.title} q${l.quantity}`));
}
process.exit(0);
