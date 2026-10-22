import { getListing, listingsInReview, recordListingReview, toListingRef } from "@/db/listings";
import { logActivity } from "@/db/ops";
import type { Channel } from "@/domain/channels/types";
import { notification } from "@/domain/notifications";
import { withContext } from "@/lib/log";
import { productOfSku, pushNotify } from "./app-notify";
import { inngest } from "./client";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";

/**
 * New listings a marketplace is still processing (Amazon checks every offer before buyers see it).
 * Every 2 minutes each one is read back: once the marketplace accepts it the product shows Live; if
 * it reports a problem, the product shows the marketplace's own reason.
 */
export async function checkListingsInReview(): Promise<{ checked: number; live: number; problems: number }> {
  let live = 0;
  let problems = 0;
  const rows = await listingsInReview();
  for (const row of rows) {
    const channel = row.channel as Channel;
    const connector = getConnector(channel);
    const listing = await getListing(row.id);
    if (!connector?.snapshotListing || !listing) continue;
    const loaded = await loadFreshAccount(channel, row.channel_account_id);
    if (!loaded.ok) continue;
    const snap = await connector.snapshotListing(loaded.context, toListingRef(listing));
    if (snap.kind !== "ok" || !snap.value.review) continue;
    const before = (
      listing.channel_payload as { review?: { state?: string; message?: string; action?: { url: string } } } | null
    )?.review;
    const review = snap.value.review;
    const label = CHANNEL_LABEL[channel];
    const title = listing.title_snapshot ?? listing.external_listing_id;
    if (review.state === "live") {
      await recordListingReview(row.id, null);
      live++;
      await logActivity({
        workspaceId: listing.workspace_id,
        channelAccountId: row.channel_account_id,
        skuId: listing.sku_id,
        message: `${label}: ${title} is now live for buyers.`,
      });
      const productId = await productOfSku(listing.sku_id);
      if (productId)
        await pushNotify(listing.workspace_id, notification.listingLive({ marketplace: label, title, productId }));
    } else if (review.state === "processing") {
      if (before?.state !== "processing") await recordListingReview(row.id, review);
    } else if (review.state === "problem") {
      problems++;
      if (
        before?.state !== "problem" ||
        before.message !== review.message ||
        before.action?.url !== review.action?.url
      ) {
        await recordListingReview(row.id, review);
        await logActivity({
          workspaceId: listing.workspace_id,
          channelAccountId: row.channel_account_id,
          skuId: listing.sku_id,
          level: "error",
          message: `${label}: ${title} is hidden from buyers. ${review.message ?? `See the listing on ${label}.`}`,
        });
      }
    }
  }
  if (rows.length) withContext({}).info({ checked: rows.length, live, problems }, "listings in review checked");
  return { checked: rows.length, live, problems };
}

export const listingReviewCheck = inngest.createFunction(
  { id: "listing-review-check", triggers: [{ cron: "*/2 * * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => step.run("check", () => checkListingsInReview()),
);
