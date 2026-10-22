import type { ActionResponse } from "@/contract/app-v1";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { leaveOp } from "@/lib/operations/account";

/** A member leaves the workspace. Their access ends at once. */
export const POST = appRoute(
  async (_req, ctx) => {
    const r = await leaveOp(ctx.workspace.id, ctx.userId, ctx.email, ctx.role);
    if (r.kind === "owner") return appError("invalid", "The owner cannot leave. Close the workspace instead.");
    if (r.kind === "not_member") return appError("invalid", "You are not a member of this workspace.");
    return appJson<ActionResponse>({ notice: `You have left ${ctx.workspace.name}.` });
  },
  { allowLocked: true },
);

export const OPTIONS = appPreflight;
