import { CHANNELS } from "@/domain/channels/types";
import { appNotify } from "./app-notify";
import { closurePass } from "./closure";
import { shopHealthCheck } from "./health";
import { importListings, makeListingDiscovery } from "./import";
import { lifecycleEmails } from "./lifecycle";
import { outsidePhotoCopy } from "./photos";
import { makePushFunction, makePushSweeper } from "./push";
import { makeListingReconcile, makeOrderPoll } from "./reconcile";
import { dataRetention } from "./retention";
import { listingReviewCheck } from "./review";
import { syncStopPass } from "./sync-stop";
import { webhookIngest } from "./webhook-ingest";
import { weeklyEmails } from "./weekly";

/** Every Inngest function the app serves. Registered at /api/inngest. */
export const functions = [
  webhookIngest,
  appNotify,
  importListings,
  lifecycleEmails,
  syncStopPass,
  closurePass,
  weeklyEmails,
  listingReviewCheck,
  shopHealthCheck,
  outsidePhotoCopy,
  dataRetention,
  ...CHANNELS.flatMap((c) => [
    makePushFunction(c),
    makePushSweeper(c),
    makeOrderPoll(c),
    makeListingReconcile(c),
    makeListingDiscovery(c),
  ]),
];
