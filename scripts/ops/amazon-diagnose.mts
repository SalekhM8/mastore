/**
 * Ops: read one Amazon listing in full (attributes, issues, product type) and the product type's
 * required attributes for offers. Read-only; never prints tokens.
 * Usage: AMAZON_ENV=production tsx --env-file=.env.local scripts/ops/amazon-diagnose.mts <channelAccountId> <sku>
 */
import { endpoints } from "@/connectors/amazon/config";
import { loadFreshAccount } from "@/jobs/credentials";

const [id = "", sku = "", pt] = process.argv.slice(2);
const loaded = await loadFreshAccount("amazon", id);
if (!loaded.ok) {
  console.log("load failed", loaded);
  process.exit(1);
}
const c = loaded.context.credentials;
const seller = c.extra?.sellerId as string;
const api = endpoints("production").api;
const get = async (path: string) => {
  const r = await fetch(`${api}${path}`, { headers: { "x-amz-access-token": c.accessToken, Accept: "application/json" } });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const item = await get(
  `/listings/2021-08-01/items/${seller}/${encodeURIComponent(sku)}?marketplaceIds=A1F83G8C2ARO7P&issueLocale=en_GB&includedData=summaries,attributes,issues,offers,fulfillmentAvailability`,
);
console.log(JSON.stringify(item, null, 1));

if (pt) {
  const def = await get(
    `/definitions/2020-09-01/productTypes/${pt}?marketplaceIds=A1F83G8C2ARO7P&requirements=LISTING_OFFER_ONLY&locale=en_GB&sellerId=${seller}`,
  );
  const url = (def.json as { schema?: { link?: { resource?: string } } })?.schema?.link?.resource;
  if (url) {
    const schema = (await (await fetch(url)).json()) as { required?: string[]; allOf?: unknown[] };
    console.log("required:", schema.required, "conditional rules:", JSON.stringify(schema.allOf)?.slice(0, 3000));
  } else console.log(JSON.stringify(def).slice(0, 2000));
}
process.exit(0);
