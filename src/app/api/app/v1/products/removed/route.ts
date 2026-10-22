import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { removedFor } from "@/lib/app-api/products";

/** Products removed in the last 30 days. */
export const GET = appRoute(async (_req, ctx) => appJson(await removedFor(ctx.workspace.id)));

export const OPTIONS = appPreflight;
