import { forgetDevice } from "@/db/app-devices";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** Signing out: this phone stops getting the user's notifications. Body: { token }. */
export const POST = appRoute(
  async (req, ctx) => {
    const token = (await body(req))?.token;
    if (typeof token !== "string" || token.length > 200) return appError("invalid");
    await forgetDevice(ctx.userId, token);
    return appJson({ ok: true });
  },
  { allowLocked: true },
);

export const OPTIONS = appPreflight;
