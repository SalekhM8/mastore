import { restoredNotice } from "@/domain/catalogue/notices";
import { act, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { restoreProduct } from "@/lib/operations/catalogue";

/** Bring back a removed product. Nothing is relisted. */
export const POST = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  return act(ctx, async (actor) => restoredNotice((await restoreProduct(actor, id)).title));
});

export const OPTIONS = appPreflight;
