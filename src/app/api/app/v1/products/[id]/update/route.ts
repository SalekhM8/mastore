import { savedNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { checkFields, UpdateInput } from "@/lib/app-api/product-input";
import { updateProduct } from "@/lib/operations/catalogue";

/**
 * Edit once; every live listing gets what changed. A listing left out of `sendTo` keeps its own
 * title, price or description from then on, as the web's "Send these changes to".
 */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const parsed = UpdateInput.safeParse(await body(req));
  if (!parsed.success) return appError("invalid", checkFields(parsed.error.issues));
  const { fields: f, itemType, sendTo } = parsed.data;
  return act(ctx, async (actor) =>
    savedNotice(
      await updateProduct(
        actor,
        id,
        {
          ...(f.title !== undefined ? { title: f.title } : {}),
          ...(f.description !== undefined ? { description: f.description } : {}),
          ...(f.priceMinor !== undefined ? { priceMinor: f.priceMinor } : {}),
          ...(f.condition !== undefined ? { condition: f.condition } : {}),
          ...(f.brand !== undefined ? { brand: f.brand } : {}),
          ...(f.colour !== undefined ? { colour: f.colour } : {}),
          ...(f.size !== undefined ? { size: f.size } : {}),
          ...(f.material !== undefined ? { material: f.material } : {}),
          ...(f.costMinor !== undefined ? { costMinor: f.costMinor } : {}),
          ...(f.barcode !== undefined ? { barcode: f.barcode } : {}),
          ...(f.photos !== undefined ? { photoUrls: f.photos } : {}),
          ...(itemType ? { itemType } : {}),
        },
        sendTo ? new Set(sendTo) : null,
      ),
    ),
  );
});

export const OPTIONS = appPreflight;
