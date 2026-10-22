import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { accountFor } from "@/lib/app-api/team";

/** Account: the login, the weekly email, closing (owner) or leaving (member). Nothing about subscriptions. */
export const GET = appRoute(async (_req, ctx) => appJson(await accountFor(ctx)));

export const OPTIONS = appPreflight;
