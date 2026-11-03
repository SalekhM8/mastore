import { purgeOldWebhookReceipts } from "@/db/webhook-events";

/**
 * Daily: raw webhook bodies are deleted after WEBHOOK_RETENTION_DAYS. They are kept that long only
 * to troubleshoot a sync, and order notifications can carry buyer details (docs/security-and-compliance.md §5).
 */
export async function retentionPass(): Promise<{ webhookReceipts: number }> {
  return { webhookReceipts: await purgeOldWebhookReceipts() };
}
