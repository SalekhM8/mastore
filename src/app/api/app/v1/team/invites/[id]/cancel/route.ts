import type { ActionResponse } from "@/contract/app-v1";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { cancelInviteOp } from "@/lib/operations/account";

/** Cancel a waiting invite. Owner only. */
export const POST = appRoute<{ id: string }>(
  async (_req, ctx, { id }) => {
    if (!(await cancelInviteOp(ctx.workspace.id, id)))
      return appError("invalid", "That invite was already used or cancelled.");
    return appJson<ActionResponse>({ notice: "Invite cancelled. The link no longer works." });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
