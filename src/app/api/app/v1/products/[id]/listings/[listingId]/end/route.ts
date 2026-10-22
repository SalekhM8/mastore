import { endingNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { endListing } from "@/lib/operations/catalogue";

/** End the product on one marketplace only. Body: { confirm: true }, as the web's tick box. */
export const POST = appRoute<{ id: string; listingId: string }>(async (req, ctx, { id, listingId }) => {
  if (!isId(id) || !isId(listingId)) return appError("not_found");
  if ((await body(req))?.confirm !== true) return appError("invalid", "Confirm to end this listing.");
  return act(ctx, async (actor) => endingNotice((await endListing(actor, id, listingId)).label));
});

export const OPTIONS = appPreflight;
