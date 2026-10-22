import { registerDevice } from "@/db/app-devices";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** An Expo push token, as Expo issues them. */
const TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/;

/** This phone, for this workspace's notifications. Body: { token, platform }. */
export const POST = appRoute(async (req, ctx) => {
  const b = await body(req);
  const token = b?.token;
  const platform = b?.platform;
  if (typeof token !== "string" || !TOKEN.test(token) || (platform !== "ios" && platform !== "android"))
    return appError("invalid");
  await registerDevice({ workspaceId: ctx.workspace.id, userId: ctx.userId, token, platform });
  return appJson({ ok: true });
});

export const OPTIONS = appPreflight;
