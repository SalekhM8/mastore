import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { productsFor, productsQuery } from "@/lib/app-api/products";

/** Products: search, stock and marketplace filters, a batch at a time. */
export const GET = appRoute(async (req, ctx) =>
  appJson(await productsFor(ctx.workspace.id, productsQuery(new URL(req.url)))),
);

export const OPTIONS = appPreflight;
