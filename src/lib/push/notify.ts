import { db } from "@/db/client";
import { inQuietHours, type Notification, THROUGH_QUIET, ukHour } from "@/domain/notifications";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";

/**
 * Sends one notification to every phone registered for a workspace whose user still belongs to it,
 * has that kind on, and is not in quiet hours (unless the kind comes through them). Through Expo's
 * push service, which hands it to Apple and Google. Never throws and never holds up the job that
 * detected the event: a push that can't be sent is logged (without the token) and dropped.
 */
const EXPO_PUSH = "https://exp.host/--/api/v2/push/send";
const TIMEOUT_MS = 8_000;

interface Target {
  id: string;
  token: string;
}

export async function notifyWorkspace(workspaceId: string, n: Notification, now: Date = new Date()): Promise<number> {
  const log = withContext({ workspaceId, channel: "push" });
  try {
    const hour = ukHour(now);
    const rows = await db()<
      (Target & { off: string[] | null; quiet: boolean | null; quiet_start: number | null; quiet_end: number | null })[]
    >`
      select d.id, d.token, s.off, s.quiet, s.quiet_start, s.quiet_end
      from public.app_devices d
      join public.workspace_members m on m.workspace_id = d.workspace_id and m.user_id = d.user_id
      left join public.app_notification_settings s on s.workspace_id = d.workspace_id and s.user_id = d.user_id
      where d.workspace_id = ${workspaceId}`;
    const targets = rows.filter((r) => {
      if ((r.off ?? []).includes(n.kind)) return false;
      const quiet = r.quiet ?? true;
      if (quiet && !THROUGH_QUIET.has(n.kind) && inQuietHours(hour, r.quiet_start ?? 22, r.quiet_end ?? 7))
        return false;
      return true;
    });
    if (targets.length === 0) return 0;
    let sent = 0;
    for (let i = 0; i < targets.length; i += 100) sent += await send(workspaceId, targets.slice(i, i + 100), n);
    return sent;
  } catch (e) {
    log.warn({ err: e, kind: n.kind }, "push not sent");
    return 0;
  }
}

async function send(workspaceId: string, batch: Target[], n: Notification): Promise<number> {
  const token = env().EXPO_ACCESS_TOKEN;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(EXPO_PUSH, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(
        batch.map((t) => ({
          to: t.token,
          title: n.title,
          body: n.body,
          sound: "default",
          priority: "high",
          channelId: "default",
          // The workspace it is about: a tap shows that workspace first.
          data: { url: n.url, workspaceId },
        })),
      ),
      signal: abort.signal,
    });
    if (!res.ok) {
      withContext({ workspaceId, channel: "push" }).warn({ status: res.status, kind: n.kind }, "push service refused");
      return 0;
    }
    const tickets = ((await res.json()) as { data?: { status: string; details?: { error?: string } }[] }).data ?? [];
    // A phone the push service no longer knows (app removed, token replaced): stop sending to it.
    const gone = batch.filter((_, i) => tickets[i]?.details?.error === "DeviceNotRegistered").map((t) => t.id);
    if (gone.length) await db()`delete from public.app_devices where id = any(${gone}::uuid[])`;
    return tickets.filter((t) => t.status === "ok").length;
  } finally {
    clearTimeout(timer);
  }
}
