import { act, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { importListings } from "@/lib/operations/channels";

/** Import listings is queued; when the runner is away it runs here, which can take a while. */
export const maxDuration = 300;

/** Import (or import again) the shop's listings. */
export const POST = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  return act(ctx, (actor) => importListings(actor, id));
});

export const OPTIONS = appPreflight;
