import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { shopSettingsFor } from "@/lib/app-api/marketplaces";
import { saveShopSettings } from "@/lib/operations/channels";

/** The shop settings form, as the web asks it, with the current answers. */
export const GET = appRoute<{ id: string }>(async (_req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const r = await shopSettingsFor(ctx.workspace.id, id);
  return r ? appJson(r) : appError("not_found");
});

/** Save it. Body: the form's values as text, by field name, as the web form posts them. */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const raw = await body(req);
  if (!raw) return appError("invalid");
  const values = Object.fromEntries(
    Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length <= 200),
  );
  return act(ctx, async (actor) => {
    await saveShopSettings(actor, id, values);
    return "Shop settings saved. Every product uses them.";
  });
});

export const OPTIONS = appPreflight;
