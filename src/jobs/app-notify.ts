import { db } from "@/db/client";
import type { Notification } from "@/domain/notifications";
import { withContext } from "@/lib/log";
import { notifyWorkspace } from "@/lib/push/notify";
import { runSoon } from "./runner";

/**
 * Phone notifications, sent from the jobs that detect each event (docs/mobile-app.md section 2).
 * Sent after the current response or job step, so a slow push service never holds up a sale or an
 * update. Never throws.
 */
export async function pushNotify(workspaceId: string, n: Notification): Promise<void> {
  try {
    // Most workspaces have no phone registered: nothing to send, and no call out at all.
    const [has] = await db()<{ any: boolean }[]>`
      select exists(select 1 from public.app_devices where workspace_id = ${workspaceId}) as any`;
    if (!has?.any) return;
    await runSoon("app-notify", () => notifyWorkspace(workspaceId, n));
  } catch (e) {
    withContext({ workspaceId, channel: "push" }).warn({ err: e, kind: n.kind }, "push not sent");
  }
}

/** The product a SKU belongs to, for where a notification opens. */
export async function productOfSku(skuId: string | null): Promise<string | null> {
  if (!skuId) return null;
  const [r] = await db()<{ product_id: string }[]>`select product_id from public.skus where id = ${skuId}`;
  return r?.product_id ?? null;
}
