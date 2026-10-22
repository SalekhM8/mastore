import { after } from "next/server";
import { enrichProductFromChannels } from "@/jobs/enrich";
import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { productFor } from "@/lib/app-api/products";

/** One product, as its web page shows it. */
export const GET = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const product = await productFor(ctx.workspace.id, id);
  if (!product) return appError("not_found");
  // As the web page does: an imported product gets missing photos, description, brand and barcode
  // from its marketplace after the answer is sent. The activity line it writes refreshes the screen.
  after(() => enrichProductFromChannels(ctx.workspace.id, id).catch(() => undefined));
  return appJson(product);
});

export const OPTIONS = appPreflight;
