import { ownNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { setListingOwn } from "@/lib/operations/catalogue";

/**
 * This marketplace's own price and/or title; the product and other marketplaces stay put.
 * Body: { priceMinor?, title? }: only what the seller changed (the web sends only changed fields too).
 */
export const POST = appRoute<{ id: string; listingId: string }>(async (req, ctx, { id, listingId }) => {
  if (!isId(id) || !isId(listingId)) return appError("not_found");
  const b = await body(req);
  const priceMinor = b?.priceMinor;
  const title = b?.title;
  if (priceMinor !== undefined && (typeof priceMinor !== "number" || !Number.isInteger(priceMinor))) {
    return appError("invalid", "Enter a price like 45 or 44.99.");
  }
  if (title !== undefined && (typeof title !== "string" || title.length > 500)) return appError("invalid");
  const values = {
    ...(priceMinor !== undefined ? { priceMinor } : {}),
    ...(title !== undefined ? { title } : {}),
  };
  return act(ctx, async (actor) => ownNotice((await setListingOwn(actor, id, listingId, values)).label, values));
});

export const OPTIONS = appPreflight;
