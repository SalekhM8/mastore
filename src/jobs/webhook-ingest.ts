import { z } from "zod";
import { findAccountByExternalId, workspacesEverConnected } from "@/db/channel-accounts";
import { getConnectorSwitch, recordDeletionRequest } from "@/db/ops";
import { syncStopped } from "@/db/sync-stop";
import { deleteWebhookReceipt, getWebhookReceipt, updateWebhookReceipt } from "@/db/webhook-events";
import type { Channel } from "@/domain/channels/types";
import { withContext } from "@/lib/log";
import { EVENTS, inngest, WebhookReceivedData } from "./client";
import { getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { processInbound } from "./inbound";
import { pollOrdersForAccount } from "./reconcile";

/**
 * Verifies and processes a webhook receipt. The ingress route only stored it.
 * See docs/reliability-and-operations.md section 4 and docs/security-and-compliance.md section 4.
 */

const EbayDeletion = z.object({
  metadata: z.object({ topic: z.literal("MARKETPLACE_ACCOUNT_DELETION") }),
  notification: z.object({
    data: z.object({ username: z.string().optional(), userId: z.string(), eiasToken: z.string().optional() }),
  }),
});

export async function processWebhookReceipt(receiptId: string): Promise<{ status: string; detail?: string }> {
  const receipt = await getWebhookReceipt(receiptId);
  if (!receipt) return { status: "missing" };
  if (receipt.status !== "received") return { status: "already", detail: receipt.status };
  const channel = receipt.channel as Channel;
  const log = withContext({ channel, requestId: receiptId });

  const sw = await getConnectorSwitch(channel);
  if (!sw.webhooks_enabled) {
    log.warn("webhooks kill switch is on; leaving receipt for later");
    return { status: "deferred", detail: "kill_switch" };
  }
  const connector = getConnector(channel);
  if (!connector) {
    await updateWebhookReceipt(receiptId, { status: "failed", error: { reason: "no_connector" } });
    return { status: "failed", detail: "no_connector" };
  }

  const verification = await connector.verifyWebhook({ headers: receipt.headers, rawBody: receipt.body, url: "" });
  if (!verification.valid) {
    await updateWebhookReceipt(receiptId, {
      status: "rejected",
      topic: verification.topic,
      error: { reason: "signature_invalid" },
    });
    log.warn({ sourceIp: undefined }, "webhook signature rejected");
    return { status: "rejected" };
  }
  await updateWebhookReceipt(receiptId, { status: "verified", topic: verification.topic });

  let payload: unknown;
  try {
    const connectorForBody = getConnector(channel as never);
    payload = connectorForBody?.parseBody ? connectorForBody.parseBody(receipt.body) : JSON.parse(receipt.body);
  } catch {
    // XML bodies (eBay Platform Notifications) are handed to the connector as text.
    payload = receipt.body;
  }

  // eBay programme requirement: record account deletion requests. Execution is a separate job.
  if (channel === "ebay" && verification.topic === "MARKETPLACE_ACCOUNT_DELETION") {
    const parsed = EbayDeletion.safeParse(payload);
    if (!parsed.success) {
      await updateWebhookReceipt(receiptId, { status: "failed", error: { reason: "deletion_shape" } });
      return { status: "failed", detail: "deletion_shape" };
    }
    // Any eBay shop ever connected to Mastore, disconnected ones too: Mastore may still hold its data.
    const workspaceIds = await workspacesEverConnected("ebay", [
      parsed.data.notification.data.userId,
      ...(parsed.data.notification.data.username ? [parsed.data.notification.data.username] : []),
    ]);
    if (workspaceIds.length === 0) {
      // Someone who never used Mastore: nothing to delete, and nothing about them is kept.
      await deleteWebhookReceipt(receiptId);
      return { status: "processed", detail: "deletion_not_ours" };
    }
    await recordDeletionRequest({
      channel: "ebay",
      externalUserId: parsed.data.notification.data.userId,
      externalUsername: parsed.data.notification.data.username ?? null,
      webhookEventId: receiptId,
      workspaceIds,
    });
    await updateWebhookReceipt(receiptId, { status: "processed" });
    return { status: "processed", detail: "deletion_recorded" };
  }

  if (!verification.externalAccountId) {
    await updateWebhookReceipt(receiptId, { status: "unmatched", error: { reason: "no_account_in_payload" } });
    return { status: "unmatched", detail: "no_account_in_payload" };
  }
  const candidates = await findAccountByExternalId(channel, verification.externalAccountId);
  const account = candidates[0];
  if (!account) {
    await updateWebhookReceipt(receiptId, { status: "unmatched", error: { reason: "account_not_connected" } });
    return { status: "unmatched", detail: "account_not_connected" };
  }
  if (await syncStopped(account.workspace_id)) {
    // Left as received: once sync is back on, the order poll catches up with what this named.
    return { status: "deferred", detail: "sync_stopped" };
  }

  let inbound = await connector.parseInbound(payload, verification.topic);
  // Some notifications name an order without its lines (eBay ORDER_CONFIRMATION, Amazon ORDER_CHANGE).
  // Fetch that one order when the connector can, else a targeted poll for this account picks it up
  // now rather than at the next scheduled poll.
  const orderTopic =
    verification.topic === "ORDER_CONFIRMATION" ||
    verification.topic === "ORDER_CHANGE" ||
    verification.topic.startsWith("order.");
  const namesOrderOnly = inbound.length === 0 && (orderTopic || Boolean(verification.externalOrderId));
  let viaPoll = false;
  if (namesOrderOnly && verification.externalOrderId && connector.pullOrder) {
    const fresh = await loadFreshAccount(channel, account.id);
    if (fresh.ok) {
      // A return can be announced a moment before the marketplace's returns service lists it (TikTok,
      // 19 Oct 2026: one second). Ask again briefly rather than leave it to the next scheduled check.
      const expectsReturn = verification.topic.includes("RETURN");
      for (let attempt = 0; attempt < (expectsReturn ? 4 : 1); attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 3_000));
        const order = await connector.pullOrder(fresh.context, verification.externalOrderId);
        if (order.kind !== "ok") {
          log.warn(
            { result: order.kind, orderId: verification.externalOrderId },
            "order fetch after notification failed",
          );
          break;
        }
        inbound = order.value;
        if (!expectsReturn || inbound.some((i) => i.type === "return")) break;
      }
    }
  }
  if (inbound.length === 0 && namesOrderOnly) {
    await pollOrdersForAccount(account);
    viaPoll = true;
  }
  const summary = viaPoll
    ? { applied: 0, duplicates: 0, unmatched: 0, ignored: 0, jobsRequested: 0, oversells: 0, viaPoll: true }
    : await processInbound(account, inbound, "webhook");
  await updateWebhookReceipt(receiptId, {
    status: "processed",
    workspaceId: account.workspace_id,
    channelAccountId: account.id,
  });
  return { status: "processed", detail: JSON.stringify(summary) };
}

export const webhookIngest = inngest.createFunction(
  {
    id: "webhook-ingest",
    triggers: [{ event: EVENTS.webhookReceived }],
    concurrency: { key: "event.data.channel", limit: 5 }, // Inngest free plan caps per-function concurrency at 5
    retries: 3,
  },
  async ({ event, step }) => {
    const data = WebhookReceivedData.parse(event.data);
    return step.run("process", () => processWebhookReceipt(data.receiptId));
  },
);
