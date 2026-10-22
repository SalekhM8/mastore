import { followNotice } from "@/domain/catalogue/notices";
import { OWN_FIELDS, type OwnField } from "@/domain/listings/own-fields";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { followMastore } from "@/lib/operations/catalogue";

/** One marketplace uses the product's title, price or description again. Body: { field }. */
export const POST = appRoute<{ id: string; listingId: string }>(async (req, ctx, { id, listingId }) => {
  if (!isId(id) || !isId(listingId)) return appError("not_found");
  const field = (await body(req))?.field;
  if (typeof field !== "string" || !(OWN_FIELDS as readonly string[]).includes(field)) return appError("invalid");
  const f = field as OwnField;
  return act(ctx, async (actor) => followNotice((await followMastore(actor, id, listingId, f)).label, f));
});

export const OPTIONS = appPreflight;
