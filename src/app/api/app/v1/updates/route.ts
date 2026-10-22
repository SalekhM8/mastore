import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { updatesFor } from "@/lib/app-api/orders";

/** Updates: problems, stopped updates with Retry, and the last 100 updates. */
export const GET = appRoute(async (_req, ctx) => appJson(await updatesFor(ctx.workspace.id, ctx.role === "owner")));

export const OPTIONS = appPreflight;
