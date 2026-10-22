import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { disconnectShop } from "@/lib/operations/channels";

/** Disconnect a shop. Owner only, confirmed: { confirm: true }. Its listings stay live on the marketplace. */
export const POST = appRoute<{ id: string }>(
  async (req, ctx, { id }) => {
    if (!isId(id)) return appError("not_found");
    if ((await body(req))?.confirm !== true) return appError("invalid", "Confirm to disconnect this marketplace.");
    return act(ctx, (actor) => disconnectShop(actor, id));
  },
  { owner: true },
);

export const OPTIONS = appPreflight;
