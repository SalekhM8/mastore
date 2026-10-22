import type { ImportDecision } from "@/contract/app-v1";
import { reviewNotice } from "@/domain/catalogue/notices";
import { act, body, isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { importCheckFor } from "@/lib/app-api/marketplaces";
import { applyReview } from "@/lib/operations/review";

/** The import check: listings that look like the same item across marketplaces. */
export const GET = appRoute(async (_req, ctx) => appJson(await importCheckFor(ctx.workspace.id)));

/**
 * "Confirm and start syncing". Body: { decisions: [{ productIds, merge, stock }] }. A stock count is
 * needed wherever one is used (one product, or items the seller says are the same): every
 * marketplace is sent it, so it is never assumed to be 0.
 */
export const POST = appRoute(async (req, ctx) => {
  const raw = (await body(req))?.decisions;
  if (!Array.isArray(raw) || raw.length > 500) return appError("invalid");
  const decisions: { productIds: string[]; merge: boolean; stock: number }[] = [];
  for (const d of raw as ImportDecision[]) {
    const ids = Array.isArray(d?.productIds) ? d.productIds.filter((x) => typeof x === "string" && isId(x)) : [];
    if (ids.length === 0 || typeof d.merge !== "boolean") return appError("invalid");
    const used = ids.length === 1 || d.merge;
    const ok = typeof d.stock === "number" && Number.isInteger(d.stock) && d.stock >= 0 && d.stock <= 100000;
    if (used && !ok)
      return appError(
        "invalid",
        "Enter how many you have for each item: a whole number, 0 or more. Nothing was changed.",
      );
    decisions.push({ productIds: ids, merge: d.merge, stock: ok ? (d.stock as number) : 0 });
  }
  return act(ctx, async (actor) => reviewNotice(await applyReview(actor, decisions)));
});

export const OPTIONS = appPreflight;
