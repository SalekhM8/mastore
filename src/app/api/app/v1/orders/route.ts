import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { ordersFor } from "@/lib/app-api/orders";

/** Orders: cancel requests, Sales figures where the workspace has them (never why not), and the counts behind Updates and Returns. */
export const GET = appRoute(async (req, ctx) => {
  const d = Number(new URL(req.url).searchParams.get("days"));
  const days = d === 7 || d === 90 ? d : 30;
  return appJson(await ordersFor(ctx.workspace.id, ctx.features.includes("dashboard"), days));
});

export const OPTIONS = appPreflight;
