/** Ops check: eBay's own status for one item. Usage: tsx scripts/ops/ebay-item-status.mts <accountId> <itemId> */
import { loadAccountContext } from "@/db/channel-accounts";
import { getConnector } from "@/jobs/connectors";

const [accountId, itemId] = process.argv.slice(2);
const loaded = await loadAccountContext(accountId as string);
const c = getConnector("ebay");
if (!loaded || !c) throw new Error("account or connector missing");
const fresh = await c.refreshCredentials(loaded.context.credentials);
if (fresh.kind !== "ok") throw new Error(fresh.kind);
const res = await fetch("https://api.ebay.com/ws/api.dll", {
  method: "POST",
  headers: {
    "X-EBAY-API-CALL-NAME": "GetItem",
    "X-EBAY-API-SITEID": "3",
    "X-EBAY-API-COMPATIBILITY-LEVEL": "1271",
    "X-EBAY-API-IAF-TOKEN": fresh.value.accessToken,
    "Content-Type": "text/xml",
  },
  body: `<?xml version="1.0" encoding="utf-8"?><GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents"><ItemID>${itemId}</ItemID></GetItemRequest>`,
});
const t = await res.text();
const pick = (k: string) => t.match(new RegExp(`<${k}>([^<]*)</${k}>`))?.[1];
console.log({ ListingStatus: pick("ListingStatus"), EndTime: pick("EndTime"), Quantity: pick("Quantity"), QuantitySold: pick("QuantitySold") });
process.exit(0);
