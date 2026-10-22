import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appPreflight, appRoute } from "@/lib/app-api/context";
import { decideReturn } from "@/lib/operations/catalogue";

/** The seller's decision on a return. Body: { restock: boolean }. Restocking is a ledger event, so every marketplace follows. */
export const POST = appRoute<{ id: string }>(async (req, ctx, { id }) => {
  if (!isId(id)) return appError("not_found");
  const restock = (await body(req))?.restock;
  if (typeof restock !== "boolean") return appError("invalid");
  return act(ctx, async (actor) => {
    const r = await decideReturn(actor, id, restock);
    if (r.alreadyDecided) return "That return was already decided.";
    return restock ? "Put back on sale everywhere." : "Kept off sale.";
  });
});

export const OPTIONS = appPreflight;
