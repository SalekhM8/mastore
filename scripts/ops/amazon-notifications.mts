/**
 * Ops: register the SQS queue as the Amazon app's notification destination (once) and subscribe one
 * connected seller to ORDER_CHANGE. Prints the destination id for AMAZON_NOTIFICATION_DESTINATION_ID.
 * Usage: AMAZON_ENV=production tsx --env-file=.env.local scripts/ops/amazon-notifications.mts <sqsArn> <channelAccountId>
 */
import { ensureDestination, subscribeSeller } from "@/connectors/amazon/notifications";
import { loadFreshAccount } from "@/jobs/credentials";
import { env } from "@/lib/env";

const [arn = "", accountId = ""] = process.argv.slice(2);
const e = env();
const cfg = {
  clientId: e.AMAZON_CLIENT_ID ?? "",
  clientSecret: e.AMAZON_CLIENT_SECRET ?? "",
  appId: e.AMAZON_APP_ID ?? "",
  env: e.AMAZON_ENV,
  draft: e.AMAZON_APP_DRAFT,
};
const dest = await ensureDestination(cfg, arn);
console.log("destination", JSON.stringify(dest));
if (dest.kind !== "ok") process.exit(1);
const loaded = await loadFreshAccount("amazon", accountId);
if (!loaded.ok) {
  console.log("account load failed", loaded.reason);
  process.exit(1);
}
console.log("subscribe", JSON.stringify(await subscribeSeller(cfg, loaded.context.credentials.accessToken, dest.value)));
process.exit(0);
