import { setAccountStatus } from "@/db/channel-accounts";
import { claimEmail, releaseEmail } from "@/db/lifecycle";
import { logActivity, ownerEmail, raiseIncident } from "@/db/ops";
import type { Channel } from "@/domain/channels/types";
import { notification } from "@/domain/notifications";
import { renderAlert } from "@/emails/lifecycle";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { withContext } from "@/lib/log";
import { pushNotify } from "./app-notify";
import { CHANNEL_LABEL } from "./connectors";

/**
 * Emails the workspace owner about a problem they need to act on now. Once per problem: the
 * incident id is the email key, and incidents are themselves one per cause, so a shop that keeps
 * refusing its sign-in sends one email, not one per failed update. Never throws: an email that
 * cannot be sent must not fail the job that noticed the problem.
 */
export async function alertOwner(
  input:
    | { kind: "disconnected"; workspaceId: string; incidentId: string; channel: Channel }
    | {
        kind: "oversell";
        workspaceId: string;
        incidentId: string;
        channel: Channel;
        productTitle: string | null;
        orderId: string | null;
      },
): Promise<void> {
  const log = withContext({ workspaceId: input.workspaceId, channel: "email" });
  // The phones too: once per problem, as the email (this runs only for a new incident).
  const marketplace = CHANNEL_LABEL[input.channel];
  await pushNotify(
    input.workspaceId,
    input.kind === "disconnected"
      ? notification.disconnected({ marketplace })
      : notification.oversell({ marketplace, title: input.productTitle ?? "An item" }),
  );
  try {
    const owner = await ownerEmail(input.workspaceId);
    if (!owner) return;
    const key = `alert_${input.kind}_${input.incidentId}`;
    if (!(await claimEmail(input.workspaceId, key))) return;
    const base = {
      appUrl: env().APP_URL,
      workspaceName: owner.workspaceName,
      marketplace: CHANNEL_LABEL[input.channel],
    };
    const msg =
      input.kind === "disconnected"
        ? renderAlert({ ...base, kind: "disconnected", reconnectPath: "/app/channels" })
        : renderAlert({ ...base, kind: "oversell", productTitle: input.productTitle, orderId: input.orderId });
    const res = await sendEmail({ to: owner.email, ...msg });
    if (!res.ok) {
      await releaseEmail(input.workspaceId, key);
      log.warn({ kind: input.kind, reason: res.reason }, "alert email not sent");
    }
  } catch (e) {
    log.warn({ kind: input.kind, err: e instanceof Error ? e.message : "unknown" }, "alert email failed");
  }
}

/**
 * A shop stopped accepting Mastore's sign-in (revoked, expired, or never stored). The shop is marked
 * for reconnecting; the first time, the seller gets one activity line, one problem and one email.
 */
export async function reportSignInLost(input: {
  workspaceId: string;
  channelAccountId: string;
  channel: Channel;
  detail: string;
  jobId?: string;
}): Promise<void> {
  await setAccountStatus(input.channelAccountId, "auth_revoked", input.detail);
  const incident = await raiseIncident({
    workspaceId: input.workspaceId,
    kind: "auth_revoked",
    severity: 1,
    channelAccountId: input.channelAccountId,
    details: input.jobId ? { job_id: input.jobId } : {},
  });
  if (!incident.fresh) return;
  const label = CHANNEL_LABEL[input.channel];
  await logActivity({
    workspaceId: input.workspaceId,
    channelAccountId: input.channelAccountId,
    level: "error",
    message: `${label} needs reconnecting: it no longer accepts Mastore's sign-in. Stock changes are not reaching ${label} until it is reconnected on Marketplaces.`,
    context: input.jobId ? { job_id: input.jobId } : {},
  });
  await alertOwner({
    kind: "disconnected",
    workspaceId: input.workspaceId,
    incidentId: incident.id,
    channel: input.channel,
  });
}
