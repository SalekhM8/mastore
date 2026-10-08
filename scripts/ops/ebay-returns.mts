/** Ops: eBay Post-Order return search for an account, last 90 days. Usage: tsx scripts/ops/ebay-returns.mts <accountId> */
import { loadFreshAccount } from "@/jobs/credentials";

const loaded = await loadFreshAccount("ebay", process.argv[2] as string);
if (!loaded.ok) throw new Error(loaded.reason);
const from = new Date(Date.now() - 90 * 86400_000).toISOString();
for (const scheme of ["IAF", "Bearer"]) {
  const r = await fetch(`https://api.ebay.com/post-order/v2/return/search?creation_date_range_from=${from}&role=SELLER&limit=5`, {
    headers: { Authorization: `${scheme} ${loaded.context.credentials.accessToken}`, "X-EBAY-C-MARKETPLACE-ID": "EBAY_GB", Accept: "application/json" },
  });
  console.log(scheme, r.status, (await r.text()).slice(0, 400));
}
process.exit(0);
