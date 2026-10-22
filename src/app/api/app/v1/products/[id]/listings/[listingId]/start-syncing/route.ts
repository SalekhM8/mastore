import { startSyncingNotice } from "@/domain/catalogue/notices";
import { act, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { startSyncingListing } from "@/lib/operations/catalogue";

/** Start syncing a listing that was on the marketplace before Mastore. */
export const POST = appRoute<{ id: string; listingId: string }>(async (_req, ctx, { id, listingId }) => {
  if (!isId(id) || !isId(listingId)) return appError("not_found");
  return act(ctx, async (actor) => startSyncingNotice(await startSyncingListing(actor, id, listingId)));
});

export const OPTIONS = appPreflight;
