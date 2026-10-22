import { removedNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { removeProduct } from "@/lib/operations/catalogue";

/** End the item everywhere and remove it (restorable for 30 days). Body: { confirm: true }, as the web's tick box. */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  if ((await body(req))?.confirm !== true) return appError("invalid", "Confirm to remove this product.");
  return act(ctx, async (actor) => removedNotice(await removeProduct(actor, id)));
});

export const OPTIONS = appPreflight;
