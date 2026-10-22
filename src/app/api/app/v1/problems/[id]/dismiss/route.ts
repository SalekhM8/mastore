import type { ActionResponse } from "@/contract/app-v1";
import { dismissIncident } from "@/db/ops";
import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** The seller has dealt with a problem. */
export const POST = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  if (!(await dismissIncident(ctx.workspace.id, id)))
    return appError(
      "invalid",
      "That problem can't be dismissed: it is closed already, or closes by itself once fixed.",
    );
  return appJson<ActionResponse>({ notice: "Dismissed." });
});

export const OPTIONS = appPreflight;
