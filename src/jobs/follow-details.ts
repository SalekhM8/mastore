import type { ChannelListingRow } from "@/db/listings";
import { addOwnFields, mastoreValuesForListing, recordListingDetails } from "@/db/listings";
import { logActivity } from "@/db/ops";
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
  const kept = changedOnMarketplace({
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
  }).filter((f) => !(listing.own_fields ?? []).includes(f));
  if (kept.length > 0) {
    await addOwnFields(listing.id, kept);
    await logActivity({
      workspaceId: input.workspaceId,
      channelAccountId: input.accountId,
      skuId: listing.sku_id,
      message: `${label}: ${kept.join(" and ")} changed on ${label}. Only ${label} has it; your other marketplaces are unchanged.`,
      context: { kept, source: input.source },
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
