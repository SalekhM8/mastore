import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { teamFor } from "@/lib/app-api/team";

/** Team: members, waiting invites (owner) and seats as counts. */
export const GET = appRoute(async (_req, ctx) => appJson(await teamFor(ctx)));

export const OPTIONS = appPreflight;
