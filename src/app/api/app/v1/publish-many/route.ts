import { body, isId } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { publishManyFor } from "@/lib/app-api/sell";
import { publishPairs } from "@/lib/operations/publish-many";

/** Planning several products asks marketplaces live: allow the time the MCP route has. */
export const maxDuration = 60;

/** Each chosen product against each shop (?ids=…&ids=…, up to 100 as on the web). */
export const GET = appRoute(async (req, ctx) => {
  const ids = new URL(req.url).searchParams.getAll("ids").filter(isId).slice(0, 100);
  if (ids.length === 0) return appError("invalid", "Choose products first.");
  return appJson(await publishManyFor(ctx.workspace.id, ids));
});

/** Publish every chosen pair that is ready now. Body: { pairs: [{ productId, accountId }] }. */
export const POST = appRoute(async (req, ctx) => {
  const raw = (await body(req))?.pairs;
  const pairs = (Array.isArray(raw) ? raw : [])
    .filter(
      (x): x is { productId: string; accountId: string } =>
        !!x && typeof x === "object" && isId(String(x.productId)) && isId(String(x.accountId)),
    )
    .slice(0, 1000);
  // As the web: at most 100 products at once, each planned within the time a request has.
  if (new Set(pairs.map((x) => x.productId)).size > 100)
    return appError("invalid", "Choose up to 100 products at once.");
  if (pairs.length === 0) return appError("invalid", "Choose at least one product and marketplace.");
  const count = await publishPairs({ workspaceId: ctx.workspace.id, userId: ctx.userId, via: "app" }, pairs);
  return appJson({
    notice: `Publishing ${count} listing${count === 1 ? "" : "s"}. This page updates as they go live.`,
  });
});

export const OPTIONS = appPreflight;
