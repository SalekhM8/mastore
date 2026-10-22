import type { ActionResponse } from "@/contract/app-v1";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { setWeeklyEmailOp } from "@/lib/operations/account";

/** Weekly sales email on or off. Owner only. Body: { on }. */
export const POST = appRoute(
  async (req, ctx) => {
    const on = (await body(req))?.on;
    if (typeof on !== "boolean") return appError("invalid");
    await setWeeklyEmailOp(ctx.workspace.id, on);
    return appJson<ActionResponse>({ notice: on ? "Weekly sales email turned on." : "Weekly sales email turned off." });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
