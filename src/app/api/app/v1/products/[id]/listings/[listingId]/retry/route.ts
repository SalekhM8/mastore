import { retryNotice } from "@/domain/catalogue/notices";
import { act, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { OperationError, retryListing } from "@/lib/operations/catalogue";

/** "Try again" on a failed listing. */
export const POST = appRoute<{ id: string; listingId: string }>(async (_req, ctx, { id, listingId }) => {
  if (!isId(id) || !isId(listingId)) return appError("not_found");
  return act(ctx, async (actor) => {
    const r = await retryListing(actor, id, listingId);
    // As the web: a marketplace that still can't take it says why, and nothing is sent.
    if (r.blocked) throw new OperationError(`Not sent. ${r.blocked}`);
    return retryNotice(r);
  });
});

export const OPTIONS = appPreflight;
