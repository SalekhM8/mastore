import { appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { marketplacesFor } from "@/lib/app-api/marketplaces";

/** Marketplaces: every connected shop as the web shows it, and what the owner can connect. */
export const GET = appRoute(async (_req, ctx) =>
  appJson(await marketplacesFor(ctx.workspace.id, ctx.role === "owner", ctx.exempt)),
);

export const OPTIONS = appPreflight;
