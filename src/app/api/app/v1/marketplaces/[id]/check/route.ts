import type { PublishResponse } from "@/contract/app-v1";
import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { OperationError } from "@/lib/operations/catalogue";
import { checkShopNow } from "@/lib/operations/channels";

/** Asks the marketplace live: orders, listings and its health. */
export const maxDuration = 60;

/** "Check this shop now". `ok` false when the health check found a problem (the web shows it as an error). */
export const POST = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  try {
    const r = await checkShopNow({ workspaceId: ctx.workspace.id, userId: ctx.userId, via: "app" }, id);
    return appJson<Omit<PublishResponse, "sent">>({ notice: r.text, ok: r.ok });
  } catch (e) {
    if (e instanceof OperationError) return appError("invalid", e.message);
    throw e;
  }
});

export const OPTIONS = appPreflight;
