import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";
import { lookupFor } from "@/lib/app-api/sell";

/** The scan: a barcode, ISBN or SKU. Opens the product that has it, or starts a new one from it. */
export const GET = appRoute(async (req, ctx) => {
  const code = (new URL(req.url).searchParams.get("code") ?? "").trim();
  // A barcode, an ISBN or any SKU the web accepts (up to 80 characters, letters, digits and punctuation).
  if (code.length < 2 || code.length > 80 || /\p{Cc}|[<>]/u.test(code))
    return appError("invalid", "That code couldn't be read. Try again.");
  return appJson(await lookupFor(ctx.workspace.id, code));
});

export const OPTIONS = appPreflight;
