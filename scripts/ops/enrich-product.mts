/** Ops: fill a product's missing details from its channel listings. Usage: tsx scripts/ops/enrich-product.mts <workspaceId> <productId> */
import { enrichProductFromChannels } from "@/jobs/enrich";

const [ws, product] = process.argv.slice(2);
console.log(JSON.stringify(await enrichProductFromChannels(ws as string, product as string)));
process.exit(0);
