import { purgeOldWebhookReceipts } from "@/db/webhook-events";
import { inngest } from "./client";

/**
 * Daily: raw webhook bodies are deleted after WEBHOOK_RETENTION_DAYS. They are kept that long only
 * to troubleshoot a sync, and order notifications can carry buyer details (docs/security-and-compliance.md §5).
 */
export const dataRetention = inngest.createFunction(
  { id: "data-retention", triggers: [{ cron: "23 3 * * *" }], retries: 1, concurrency: { limit: 1 } },
  async ({ step }) => ({ webhookReceipts: await step.run("webhook-receipts", () => purgeOldWebhookReceipts()) }),
);
