import { z } from "zod";
import { findAccountByExternalId, workspacesEverConnected } from "@/db/channel-accounts";
import { getConnectorSwitch, recordDeletionRequest } from "@/db/ops";
import { syncStopped } from "@/db/sync-stop";
import {
  countWebhookAttempt,
  deferWebhookReceipt,
  deleteWebhookReceipt,
  dueWebhookReceipts,
  getWebhookReceipt,
  reopenWebhookReceipt,
  updateWebhookReceipt,
  WEBHOOK_MAX_ATTEMPTS,
} from "@/db/webhook-events";
import type { Channel } from "@/domain/channels/types";
import { withContext } from "@/lib/log";
import { getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { processInbound } from "./inbound";
import { pollOrdersForAccount } from "./reconcile";

/**
 * Verifies and processes a webhook receipt. The ingress route only stored it.
 * See docs/reliability-and-operations.md section 4 and docs/security-and-compliance.md section 4.
 */

const SHOPIFY_PRIVACY = new Set(["customers/data_request", "customers/redact", "shop/redact"]);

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

  // Shopify's mandatory privacy webhooks. Mastore keeps no customer data from Shopify orders (it never
  // asks for it), so a customer's data request or redaction has nothing to act on, and its receipt,
  // which names the customer, is deleted at once. A store's redaction (sent 48 hours after the app is
  // uninstalled) is recorded like an eBay account deletion: everything held for that store is deleted.
  if (channel === "shopify" && SHOPIFY_PRIVACY.has(verification.topic)) {
    if (verification.topic !== "shop/redact" || !verification.externalAccountId) {
      await deleteWebhookReceipt(receiptId);
      return { status: "processed", detail: "privacy_nothing_held" };
    }
    const workspaceIds = await workspacesEverConnected("shopify", [verification.externalAccountId]);
    if (workspaceIds.length === 0) {
      await deleteWebhookReceipt(receiptId);
      return { status: "processed", detail: "redact_not_ours" };
    }
    await recordDeletionRequest({
      channel: "shopify",
      externalUserId: verification.externalAccountId,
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
  // WooCommerce sends the whole order: an empty answer means the order took no stock, not that it is missing.
  const wholeOrder = channel === "woocommerce";
  const namesOrderOnly = inbound.length === 0 && !wholeOrder && (orderTopic || Boolean(verification.externalOrderId));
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

/** How long a receipt that is waiting (kill switch on, sync stopped) is left before it is tried again. */
const WAIT_MS = { kill_switch: 5 * 60_000, sync_stopped: 60 * 60_000 } as const;

/**
 * Processes one receipt, counting the try; a receipt that is waiting is set aside for a while, one
 * that has failed too often is marked failed. Used right after the ack and by the tick's sweep.
 */
export async function processWebhookNow(receiptId: string): Promise<{ status: string; detail?: string }> {
  const attempt = await countWebhookAttempt(receiptId);
  if (attempt > WEBHOOK_MAX_ATTEMPTS) {
    await updateWebhookReceipt(receiptId, { status: "failed", error: { reason: "gave_up", attempts: attempt - 1 } });
    return { status: "failed", detail: "gave_up" };
  }
  // Left part-way by a run that stopped: process it in full again (every step is safe to repeat).
  await reopenWebhookReceipt(receiptId);
  const r = await processWebhookReceipt(receiptId);
  if (r.status === "deferred") {
    await deferWebhookReceipt(receiptId, r.detail === "sync_stopped" ? WAIT_MS.sync_stopped : WAIT_MS.kill_switch);
  }
  return r;
}

/** Sends receipts that were never processed, oldest first, for at most `budgetMs`. For the tick. */
export async function sweepWebhooks(budgetMs = 50_000): Promise<{ processed: number; left: number }> {
  const deadline = Date.now() + budgetMs;
  const due = await dueWebhookReceipts(200);
  let processed = 0;
  for (const r of due) {
    if (Date.now() >= deadline) break;
    try {
      await processWebhookNow(r.id);
    } catch (e) {
      withContext({ channel: r.channel, requestId: r.id }).error({ err: e }, "webhook processing failed");
    }
    processed++;
  }
  return { processed, left: due.length - processed };
}
