import type { ActionResponse } from "@/contract/app-v1";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ownerOfCtx } from "@/lib/app-api/team";
import { cancelClosureOp } from "@/lib/operations/account";

/** Cancel a requested closure. Owner only. */
export const POST = appRoute(
  async (_req, ctx) => {
    if (ctx.role !== "owner") return appError("owner_only");
    const r = await cancelClosureOp(ownerOfCtx(ctx), ctx.billing);
    if (r.kind === "none") return appError("invalid", "There is no closure to cancel.");
    if (!r.renewed)
      return appError(
        "invalid",
        "Closure cancelled, but one step didn't finish. Email hello@mastorehq.com and we'll sort it.",
      );
    // Cancelling can leave a workspace that can't be used (its time ran out during the closure): say only that.
    return appJson<ActionResponse>({
      notice: r.needsPlan
        ? "Closure cancelled. This workspace can't be used in the app right now."
        : "Closure cancelled. Your workspace stays open.",
    });
  },
  { allowLocked: true },
);

export const OPTIONS = appPreflight;
