import type { ActionResponse } from "@/contract/app-v1";
import { settleCancelRequest } from "@/db/sales";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** "I've dealt with it" on a buyer's cancel request, as the web's: the banner goes, stock is unchanged. */
export const POST = appRoute(async (req, ctx) => {
  const b = (await body(req)) ?? {};
  const line = typeof b.line === "string" && b.line.length > 0 && b.line.length <= 200 ? b.line : null;
  if (!line) return appError("invalid", "That order could not be found. Pull down to refresh and try again.");
  const done = await settleCancelRequest(ctx.workspace.id, line, { userId: ctx.userId, email: ctx.email });
  return appJson<ActionResponse>({
    notice: done
      ? "Marked as dealt with. If the marketplace confirms the cancellation, Mastore still puts the stock back."
      : "That request is already dealt with.",
  });
});

export const OPTIONS = appPreflight;
