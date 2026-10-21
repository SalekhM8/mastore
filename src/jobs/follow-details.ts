import type { ChannelListingRow } from "@/db/listings";
import { addOwnFields, mastoreValuesForListing, recordListingDetails } from "@/db/listings";
import { logActivity, productTitleForSku } from "@/db/ops";
import type { Channel } from "@/domain/channels/types";
import { changedOnMarketplace } from "@/domain/listings/own-fields";
import { priceFor, ruleFrom } from "@/domain/pricing/rules";
import { CHANNEL_LABEL } from "./connectors";

/**
 * A title or price the seller set on the marketplace itself becomes that listing's own: Mastore
 * edits skip it from then on, and Mastore shows the live value. Used by webhooks and by the regular
 * listing check, so a marketplace that sends no message for price edits is still followed.
 */
export async function followListingDetails(input: {
  workspaceId: string;
  accountId: string;
  channel: Channel;
  listing: Pick<ChannelListingRow, "id" | "sku_id" | "price_minor" | "title_snapshot" | "own_fields">;
  live: { priceMinor: number; title: string };
  source: string;
}): Promise<{ kept: string[] }> {
  const { listing, live, channel } = input;
  const label = CHANNEL_LABEL[channel];
  const mastore = await mastoreValuesForListing(listing.id);
  const changed = changedOnMarketplace({
    channel,
    lastKnown: {
      priceMinor: listing.price_minor === null ? null : Number(listing.price_minor),
      title: listing.title_snapshot,
    },
    live,
    ...(mastore
      ? {
          mastore: {
            title: mastore.title,
            priceMinor: priceFor(mastore.basePriceMinor, ruleFrom(mastore.accountDefaults)),
          },
        }
      : {}),
  });
  const own = listing.own_fields ?? [];
  const kept = changed.filter((f) => !own.includes(f));
  // A value the listing already keeps as its own, changed again on the marketplace: nothing to keep,
  // but the seller still sees that it changed and to what.
  const changedAgain = changed.filter((f) => own.includes(f));
  const pounds = (m: number) => `£${(m / 100).toFixed(2)}`;
  const what = (fields: readonly string[]) =>
    fields
      .map((f) =>
        f === "price"
          ? `the price ${listing.price_minor !== null ? `from ${pounds(Number(listing.price_minor))} ` : ""}to ${pounds(live.priceMinor)}`
          : `the title to "${live.title}"`,
      )
      .join(" and ");
  if (kept.length > 0) await addOwnFields(listing.id, kept);
  if (kept.length > 0 || changedAgain.length > 0) {
    const item = (await productTitleForSku(listing.sku_id)) ?? listing.title_snapshot ?? "a listing";
    await logActivity({
      workspaceId: input.workspaceId,
      channelAccountId: input.accountId,
      skuId: listing.sku_id,
      message: `${label}: ${item} had ${what([...kept, ...changedAgain])} changed on ${label}. Mastore keeps that on ${label} only; your product and other marketplaces stay as they were. To send the product's value instead, choose ${[...kept, ...changedAgain].map((f) => `"Use the product's ${f}"`).join(" or ")} on the product page.`,
      context: { kept, changed_again: changedAgain, source: input.source },
    });
  }
  if (live.priceMinor > 0 || live.title) {
    await recordListingDetails(listing.id, {
      ...(live.title ? { title: live.title } : {}),
      ...(live.priceMinor > 0 ? { priceMinor: live.priceMinor } : {}),
    });
  }
  return { kept };
}
