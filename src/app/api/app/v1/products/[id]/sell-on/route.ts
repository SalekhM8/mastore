import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { sellOnFor } from "@/lib/app-api/sell";

/** Planning asks each marketplace live (categories, requirements): allow it the time the web's MCP route has. */
export const maxDuration = 60;

/** Sell on: every connected shop for this product, with Mastore's category and details filled in. */
export const GET = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const r = await sellOnFor(ctx.workspace.id, id, ctx.role === "owner");
  return r ? appJson(r) : appError("not_found");
});

export const OPTIONS = appPreflight;
