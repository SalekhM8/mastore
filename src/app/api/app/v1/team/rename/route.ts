import type { ActionResponse } from "@/contract/app-v1";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ownerOfCtx } from "@/lib/app-api/team";
import { renameWorkspaceOp } from "@/lib/operations/account";

/** Rename the workspace. Owner only. Body: { name }. */
export const POST = appRoute(
  async (req, ctx) => {
    const r = await renameWorkspaceOp(ownerOfCtx(ctx), (await body(req))?.name);
    if (r.kind === "invalid") return appError("invalid", "Use 1 to 80 characters for the workspace name.");
    return appJson<ActionResponse>({
      notice: r.kind === "unchanged" ? "The workspace name is unchanged." : `The workspace is now called ${r.name}.`,
    });
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
