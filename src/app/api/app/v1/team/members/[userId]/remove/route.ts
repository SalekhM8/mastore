import type { ActionResponse } from "@/contract/app-v1";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ownerOfCtx } from "@/lib/app-api/team";
import { removeMemberOp } from "@/lib/operations/account";

/** Remove a member, confirmed: { confirm: true }. Owner only. Their access ends at once. */
export const POST = appRoute<{ userId: string }>(
  async (req, ctx, { userId }) => {
    if ((await body(req))?.confirm !== true) return appError("invalid", "Confirm to remove this person.");
    const r = await removeMemberOp(ownerOfCtx(ctx), userId);
    if (r.kind === "self") return appError("invalid", "You can't remove yourself.");
    if (r.kind === "not_member") return appError("invalid", "That person is not a member.");
    return appJson<ActionResponse>({ notice: `${r.email ?? "The member"} no longer has access.` });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
