import { NOTIFICATION_KINDS, type NotificationKind } from "@/domain/notifications";
import { db } from "./client";

/** A phone's push token for a workspace and user: added, or seen again. */
export async function registerDevice(input: {
  workspaceId: string;
  userId: string;
  token: string;
  platform: "ios" | "android";
}): Promise<void> {
  // A phone gets one person's notifications, for the workspace it shows: switching workspace, or
  // someone else signing in on it, moves it rather than adding to it.
  await db()`
    delete from public.app_devices
    where token = ${input.token} and (user_id <> ${input.userId} or workspace_id <> ${input.workspaceId})`;
  await db()`
    insert into public.app_devices (workspace_id, user_id, token, platform)
    values (${input.workspaceId}, ${input.userId}, ${input.token}, ${input.platform})
    on conflict (workspace_id, token) do update
      set user_id = excluded.user_id, platform = excluded.platform, last_seen_at = now()`;
}

/** Signing out: the phone stops getting this user's notifications, for every workspace. */
export async function forgetDevice(userId: string, token: string): Promise<void> {
  await db()`delete from public.app_devices where user_id = ${userId} and token = ${token}`;
}

export interface Settings {
  off: NotificationKind[];
  quiet: boolean;
  quietStart: number;
  quietEnd: number;
}

export async function notificationSettings(workspaceId: string, userId: string): Promise<Settings> {
  const [r] = await db()<{ off: string[]; quiet: boolean; quiet_start: number; quiet_end: number }[]>`
    select off, quiet, quiet_start, quiet_end from public.app_notification_settings
    where workspace_id = ${workspaceId} and user_id = ${userId}`;
  return r
    ? {
        off: r.off.filter((k): k is NotificationKind => (NOTIFICATION_KINDS as readonly string[]).includes(k)),
        quiet: r.quiet,
        quietStart: r.quiet_start,
        quietEnd: r.quiet_end,
      }
    : { off: [], quiet: true, quietStart: 22, quietEnd: 7 };
}

export async function saveNotificationSettings(workspaceId: string, userId: string, s: Settings): Promise<void> {
  await db()`
    insert into public.app_notification_settings (workspace_id, user_id, off, quiet, quiet_start, quiet_end)
    values (${workspaceId}, ${userId}, ${s.off}, ${s.quiet}, ${s.quietStart}, ${s.quietEnd})
    on conflict (workspace_id, user_id) do update
      set off = excluded.off, quiet = excluded.quiet, quiet_start = excluded.quiet_start,
          quiet_end = excluded.quiet_end, updated_at = now()`;
}
