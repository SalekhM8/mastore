import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { returnsFor } from "@/lib/app-api/orders";

/** Returns waiting for the seller's decision, and those decided. */
export const GET = appRoute(async (_req, ctx) => appJson(await returnsFor(ctx.workspace.id)));

export const OPTIONS = appPreflight;
