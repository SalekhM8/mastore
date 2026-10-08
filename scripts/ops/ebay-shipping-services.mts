/** Ops: eBay UK domestic shipping services valid for selling. Usage: tsx scripts/ops/ebay-shipping-services.mts <accountId> */
import { loadFreshAccount } from "@/jobs/credentials";

const loaded = await loadFreshAccount("ebay", process.argv[2] as string);
if (!loaded.ok) throw new Error(loaded.reason);
const res = await fetch("https://api.ebay.com/ws/api.dll", {
  method: "POST",
  headers: {
    "X-EBAY-API-CALL-NAME": "GeteBayDetails",
    "X-EBAY-API-SITEID": "3",
    "X-EBAY-API-COMPATIBILITY-LEVEL": "1271",
    "X-EBAY-API-IAF-TOKEN": loaded.context.credentials.accessToken,
    "Content-Type": "text/xml",
  },
  body: `<?xml version="1.0" encoding="utf-8"?><GeteBayDetailsRequest xmlns="urn:ebay:apis:eBLBaseComponents"><DetailName>ShippingServiceDetails</DetailName></GeteBayDetailsRequest>`,
});
const t = await res.text();
for (const b of t.split("<ShippingServiceDetails>").slice(1)) {
  const g = (k: string) => b.match(new RegExp(`<${k}>([^<]*)</${k}>`))?.[1];
  if (g("ValidForSellingFlow") !== "true" || g("InternationalService") === "true") continue;
  console.log(`${g("ShippingService")} | ${g("Description")} | ${g("ShippingCarrier") ?? ""}`);
}
process.exit(0);
