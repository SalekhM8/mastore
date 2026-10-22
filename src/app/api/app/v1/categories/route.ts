import type { CategoriesResponse } from "@/contract/app-v1";
import { searchCategoriesFor } from "@/jobs/listing-plan";
import { isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** "Change category" search on one connected shop (Amazon: its catalogue, by words, barcode or ASIN). */
export const GET = appRoute(async (req, ctx) => {
  const u = new URL(req.url);
  const account = u.searchParams.get("account") ?? "";
  const q = (u.searchParams.get("q") ?? "").trim().slice(0, 120);
  if (!isId(account)) return appError("invalid");
  if (q.length < 2) return appJson<CategoriesResponse>({ results: [] });
  const results = await searchCategoriesFor(ctx.workspace.id, account, q);
  return appJson<CategoriesResponse>({ results: results.slice(0, 30).map((c) => ({ id: c.id, name: c.name })) });
});

export const OPTIONS = appPreflight;
