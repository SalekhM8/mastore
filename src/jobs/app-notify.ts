import { db } from "@/db/client";
import type { Notification } from "@/domain/notifications";
import { withContext } from "@/lib/log";
import { notifyWorkspace } from "@/lib/push/notify";
import { AppNotifyData, EVENTS, inngest } from "./client";

/**
 * Phone notifications, sent from the jobs that detect each event (docs/mobile-app.md section 2).
 * The detecting job only queues it, so a slow push service never holds up a sale or an update; if
 * the job runner can't be reached, it is sent straight away instead. Never throws.
 */
export async function pushNotify(workspaceId: string, n: Notification): Promise<void> {
  try {
    // Most workspaces have no phone registered: nothing to queue, and no call out at all.
    const [has] = await db()<{ any: boolean }[]>`
      select exists(select 1 from public.app_devices where workspace_id = ${workspaceId}) as any`;
    if (!has?.any) return;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          inngest.send({ name: EVENTS.appNotify, data: { workspaceId, ...n } }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("queue timeout")), QUEUE_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // The runner didn't take it in time: send it here. (A send that lands after the timeout could
      // also go out from the runner: a rare second copy, never a lost one.)
      await notifyWorkspace(workspaceId, n);
    }
  } catch (e) {
    withContext({ workspaceId, channel: "push" }).warn({ err: e, kind: n.kind }, "push not queued or sent");
  }
}

/** How long a job waits for the job runner to take a notification before sending it itself. */
const QUEUE_TIMEOUT_MS = 3_000;

/** The product a SKU belongs to, for where a notification opens. */
export async function productOfSku(skuId: string | null): Promise<string | null> {
  if (!skuId) return null;
  const [r] = await db()<{ product_id: string }[]>`select product_id from public.skus where id = ${skuId}`;
  return r?.product_id ?? null;
}

export const appNotify = inngest.createFunction(
  { id: "app-notify", triggers: [{ event: EVENTS.appNotify }], retries: 1 },
  async ({ event, step }) => {
    const d = AppNotifyData.parse(event.data);
    return step.run("send", () =>
      notifyWorkspace(d.workspaceId, { kind: d.kind, title: d.title, body: d.body, url: d.url }),
    );
  },
);
