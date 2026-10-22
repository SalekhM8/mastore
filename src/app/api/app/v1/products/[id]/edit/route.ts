import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { editFor } from "@/lib/app-api/sell";

/** The edit form's current values, and the live listings changes can go to. */
export const GET = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const r = await editFor(ctx.workspace.id, id);
  return r ? appJson(r) : appError("not_found");
});

export const OPTIONS = appPreflight;
