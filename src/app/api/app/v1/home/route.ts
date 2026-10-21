import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { homeFor } from "@/lib/app-api/home";

/** Home: the web Dashboard's numbers, banners and activity in one call. */
export const GET = appRoute(async (_req, ctx) => appJson(await homeFor(ctx.workspace.id)));

export const OPTIONS = appPreflight;
