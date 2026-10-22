import type { ActionResponse } from "@/contract/app-v1";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ownerOfCtx } from "@/lib/app-api/team";
import { requestClosureOp } from "@/lib/operations/account";

/**
 * Close the workspace (in 30 days, cancellable). Owner only. Body: { confirm: <workspace name> }.
 * Words say nothing about subscriptions (store rules): a step the payment side refused is reported
 * as an unfinished step, with who to email.
 */
export const POST = appRoute(
  async (req, ctx) => {
    if (ctx.role !== "owner") return appError("owner_only");
    const r = await requestClosureOp(ownerOfCtx(ctx), ctx.billing, (await body(req))?.confirm);
    if (r.kind === "mismatch") return appError("invalid", "Type the workspace name exactly to confirm.");
    if (r.kind === "already") return appJson<ActionResponse>({ notice: "Closure is already requested." });
    if (!r.renewalStopped)
      return appError(
        "invalid",
        "Closure requested, but one step didn't finish. Email hello@mastorehq.com and we'll sort it.",
      );
    return appJson<ActionResponse>({ notice: "Closure requested. We have emailed you the date." });
  },
  { allowLocked: true },
);

export const OPTIONS = appPreflight;
