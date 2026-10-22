import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { activityFor } from "@/lib/app-api/orders";

/** All activity, newest first, 50 at a time (?offset=). */
export const GET = appRoute(async (req, ctx) => {
  const o = Number.parseInt(new URL(req.url).searchParams.get("offset") ?? "0", 10);
  const offset = Number.isFinite(o) ? Math.max(0, Math.min(o, 50_000)) : 0;
  return appJson(await activityFor(ctx.workspace.id, offset, 50));
});

export const OPTIONS = appPreflight;
