import type { ActionResponse, NotificationSettings } from "@/contract/app-v1";
import { notificationSettings, saveNotificationSettings } from "@/db/app-devices";
import { NOTIFICATION_KINDS, NOTIFICATION_LABEL, type NotificationKind, THROUGH_QUIET } from "@/domain/notifications";
import { body } from "@/lib/app-api/actions";
import { appError, appJson, appPreflight, appRoute } from "@/lib/app-api/context";

/** More › Notifications for this user in this workspace. */
export const GET = appRoute(async (_req, ctx) => {
  const s = await notificationSettings(ctx.workspace.id, ctx.userId);
  return appJson<NotificationSettings>({
    kinds: NOTIFICATION_KINDS.map((k) => ({
      kind: k,
      title: NOTIFICATION_LABEL[k].title,
      hint: NOTIFICATION_LABEL[k].hint,
      on: !s.off.includes(k),
      throughQuiet: THROUGH_QUIET.has(k),
    })),
    quiet: s.quiet,
    quietStart: s.quietStart,
    quietEnd: s.quietEnd,
  });
});

const hour = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 23;

/** Save them. Body: { off: kind[], quiet, quietStart, quietEnd }. */
export const POST = appRoute(async (req, ctx) => {
  const b = await body(req);
  const off = Array.isArray(b?.off) ? b.off : null;
  if (
    !off?.every((k) => (NOTIFICATION_KINDS as readonly unknown[]).includes(k)) ||
    typeof b?.quiet !== "boolean" ||
    !hour(b.quietStart) ||
    !hour(b.quietEnd)
  )
    return appError("invalid");
  await saveNotificationSettings(ctx.workspace.id, ctx.userId, {
    off: [...new Set(off as NotificationKind[])],
    quiet: b.quiet,
    quietStart: b.quietStart,
    quietEnd: b.quietEnd,
  });
  return appJson<ActionResponse>({ notice: "Saved." });
});

export const OPTIONS = appPreflight;
