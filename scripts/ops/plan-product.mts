/** Ops: print the Sell-on plan for one product. Usage: AMAZON_ENV=production tsx --env-file=.env.local scripts/ops/plan-product.mts <workspaceId> <productId>. It saves suggestions to the database it points at, so match production settings. */
import { planProduct } from "@/jobs/listing-plan";

const [ws, product] = process.argv.slice(2);
const t0 = Date.now();
const r = await planProduct(ws as string, product as string);
console.log(`planned in ${Date.now() - t0} ms`);
for (const p of r?.plans ?? []) {
  console.log(`\n== ${p.label} (${p.accountName}) ready=${p.ready} ${p.unavailable ?? ""}`);
  console.log("category:", p.category?.name, "| suggestions:", p.suggestions.slice(0, 3).map((s) => s.name));
  console.log("filled:", p.values);
  console.log("missing:", p.missing.map((m) => m.label ?? m.name), "| problems:", p.problems);
}
process.exit(0);
