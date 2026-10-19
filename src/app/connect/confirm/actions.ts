"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { claimPendingConnection } from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import { EVENTS, inngest } from "@/jobs/client";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { withContext } from "@/lib/log";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { requireWorkspace } from "@/lib/workspace";

/** Connects the waiting marketplace shop to the signed-in seller's current workspace. Single use. */
export async function confirmConnection(): Promise<void> {
  const { workspace, email } = await requireWorkspace();
  const jar = await cookies();
  const token = jar.get(PENDING_CONNECT_COOKIE)?.value;
  jar.delete(PENDING_CONNECT_COOKIE);
  if (!token) redirect("/app/channels");
  const claimed = await claimPendingConnection(token, workspace.id);
  if (!claimed) {
    redirect(
      `/app/channels?error=${encodeURIComponent("That connection has expired. Connect TikTok Shop again from here.")}`,
    );
  }
  const label = CHANNEL_LABEL[claimed.pending.channel];
  await logActivity({
    workspaceId: workspace.id,
    channelAccountId: claimed.accountId,
    message: `${label} account ${claimed.pending.displayName} connected from ${label}'s app store by ${email ?? "the owner"}.`,
  });
  try {
    await inngest.send({
      name: EVENTS.accountConnected,
      data: { workspaceId: workspace.id, channel: claimed.pending.channel, channelAccountId: claimed.accountId },
    });
  } catch (e) {
    withContext({ workspaceId: workspace.id, channel: claimed.pending.channel }).warn(
      { err: e },
      "could not emit account.connected",
    );
  }
  redirect(
    `/app/channels?notice=${encodeURIComponent(`${label} connected as ${claimed.pending.displayName}. Ready to publish.`)}`,
  );
}

/** Drops the waiting connection without connecting anything. */
export async function cancelConnection(): Promise<void> {
  (await cookies()).delete(PENDING_CONNECT_COOKIE);
  redirect("/app/channels");
}
