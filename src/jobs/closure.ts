import { closuresDue, connectedAccountIds, softDeleteWorkspace } from "@/db/account";
import { disconnectAccount } from "@/db/channel-accounts";
import { claimEmail, releaseEmail } from "@/db/lifecycle";
import { logActivity } from "@/db/ops";
import { CLOSURE_DAYS, closureDeletesAt, closureRequestedAt } from "@/domain/account";
import { renderClosure } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { revokeAllConnectorTokens } from "@/lib/mcp/session";
import { stripe } from "@/lib/stripe";
import { inngest } from "./client";

/**
 * Hourly: closes every workspace whose owner asked CLOSURE_DAYS ago. Each marketplace is
 * disconnected the same way the Marketplaces page does it (stored credentials erased, queued pushes
 * cancelled), AI assistants are signed out, the subscription is ended if it is still running, and the
 * workspace is marked deleted. Rows are kept: hard deletion is a separate, human-reviewed step
 * (docs/security-and-compliance.md). The owner is emailed once when it is done.
 */
export async function runClosures(now = new Date()): Promise<{ closed: number }> {
  const log = withContext({ channel: "account" });
  const before = new Date(now.getTime() - CLOSURE_DAYS * 86_400_000);
  let closed = 0;
  for (const w of await closuresDue(before)) {
    const requested = closureRequestedAt(w.settings);
    if (!requested) continue;
    for (const id of await connectedAccountIds(w.id)) await disconnectAccount(w.id, id);
    await revokeAllConnectorTokens(w.id);
    const client = stripe();
    if (client && w.stripe_subscription_id) {
      try {
        await client.subscriptions.cancel(w.stripe_subscription_id);
      } catch (e) {
        // Already ended (it was set not to renew) is the usual reason; anything else is logged for a look.
        log.warn({ workspaceId: w.id, err: e }, "closure: subscription cancel failed");
      }
    }
    await logActivity({
      workspaceId: w.id,
      level: "warn",
      message: "Workspace closed as requested. Marketplaces disconnected and their access deleted.",
    });
    if (!(await softDeleteWorkspace(w.id, now))) continue;
    closed++;
    if (w.owner_email && (await claimEmail(w.id, "closure_done"))) {
      const msg = renderClosure("closed", {
        appUrl: env().APP_URL,
        workspaceName: w.name,
        closesOn: closureDeletesAt(requested),
      });
      const res = await sendEmail({ to: w.owner_email, ...msg });
      if (!res.ok) {
        await releaseEmail(w.id, "closure_done");
        log.warn({ workspaceId: w.id, reason: res.reason }, "closure email not sent");
      }
    }
  }
  return { closed };
}

export const closurePass = inngest.createFunction(
  { id: "workspace-closure", triggers: [{ cron: "37 * * * *" }], retries: 0, concurrency: { limit: 1 } },
  async ({ step }) => step.run("close", () => runClosures()),
);
