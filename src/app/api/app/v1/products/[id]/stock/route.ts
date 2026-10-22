import { stockSetNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { setStock } from "@/lib/operations/catalogue";

/** Set stock to an exact number: every live listing follows. Body: { quantity }. */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  const b = await body(req);
  const quantity = b?.quantity;
  if (!isId(id)) return appError("not_found");
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 0 || quantity > 100000) {
    return appError("invalid", "Enter a whole number from 0 to 100,000.");
  }
  // The app has no Edit details yet (stage 3): it says where to change the type.
  return act(ctx, async (actor) =>
    stockSetNotice(await setStock(actor, id, quantity), "under Edit details on mastorehq.com"),
  );
});

export const OPTIONS = appPreflight;
