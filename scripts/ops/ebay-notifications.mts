/**
 * Ops check: what eBay notification preferences does a connected account have?
 * Usage: pnpm exec tsx --env-file=.env.local scripts/ops/ebay-notifications.mts <channelAccountId> [--fix]
 * With --fix it re-runs SetNotificationPreferences for that account. Prints no tokens.
 */
import { loadAccountContext } from "@/db/channel-accounts";
import { getConnector } from "@/jobs/connectors";
import { env } from "@/lib/env";

const id = process.argv[2];
if (!id) throw new Error("channel account id required");
const loaded = await loadAccountContext(id);
if (!loaded) throw new Error("account not found");
const e = env();
const connector = getConnector("ebay");
if (!connector) throw new Error("eBay not configured");
const fresh = await connector.refreshCredentials(loaded.context.credentials);
if (fresh.kind !== "ok") throw new Error(`token refresh failed: ${fresh.kind}`);
const token = fresh.value.accessToken;
const host = e.EBAY_ENV === "production" ? "https://api.ebay.com/ws/api.dll" : "https://api.sandbox.ebay.com/ws/api.dll";

async function trading(call: string, inner: string): Promise<string> {
  const res = await fetch(host, {
    method: "POST",
    headers: {
      "X-EBAY-API-CALL-NAME": call,
      "X-EBAY-API-SITEID": "3",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1331",
      "X-EBAY-API-IAF-TOKEN": token,
      "Content-Type": "text/xml",
    },
    body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents">${inner}</${call}Request>`,
  });
  return res.text();
}

const strip = (x: string) => x.replace(/<\?xml[^>]*>/, "").replace(/\s+/g, " ");
console.log("env:", e.EBAY_ENV, "| app url configured:", `${e.APP_URL}/api/webhooks/ebay`);
console.log("APP level:", strip(await trading("GetNotificationPreferences", "<PreferenceLevel>Application</PreferenceLevel>")).slice(0, 1200));
console.log("USER level:", strip(await trading("GetNotificationPreferences", "<PreferenceLevel>User</PreferenceLevel>")).slice(0, 1500));
const item = process.argv.find((a) => /^\d{12}$/.test(a));
if (item) {
  const start = new Date(Date.now() - 24 * 3600_000).toISOString();
  console.log(
    "USAGE for item:",
    strip(await trading("GetNotificationsUsage", `<ItemID>${item}</ItemID><StartTime>${start}</StartTime>`)).slice(0, 4000),
  );
}
if (process.argv.includes("--fix")) {
  // --oauth: register with the OAuth token even when an Auth'n'Auth token is stored (whitelisting check).
  const creds = process.argv.includes("--oauth")
    ? { ...fresh.value, extra: Object.fromEntries(Object.entries(fresh.value.extra ?? {}).filter(([k]) => k !== "authNAuthToken")) }
    : fresh.value;
  const r = await connector.subscribeSellerEvents?.({ ...loaded.context, credentials: creds });
  console.log("re-subscribe:", JSON.stringify(r));
}
process.exit(0);
