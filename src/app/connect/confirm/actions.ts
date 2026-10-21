"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { claimPendingConnection } from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import { EVENTS, inngest } from "@/jobs/client";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { canConnect } from "@/lib/launch";
import { withContext } from "@/lib/log";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { requireOwner } from "@/lib/workspace";

/** Connects the waiting marketplace shop to the signed-in seller's current workspace. Single use. */
export async function confirmConnection(): Promise<void> {
  const { workspace, email, billing } = await requireOwner();
  const jar = await cookies();
  const token = jar.get(PENDING_CONNECT_COOKIE)?.value;
  jar.delete(PENDING_CONNECT_COOKIE);
  if (!token) redirect("/app/channels");
  const claimed = await claimPendingConnection(token, workspace.id);
  if (!claimed) {
    const again = canConnect("tiktok", billing.exempt)
      ? "Connect TikTok Shop again from here."
      : "Install Mastore again from the TikTok Shop app store.";
    redirect(`/app/channels?error=${encodeURIComponent(`That connection has expired. ${again}`)}`);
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
  redirect(`/app/channels/${claimed.accountId}/settings?welcome=1`);
}

/** Drops the waiting connection without connecting anything. */
export async function cancelConnection(): Promise<void> {
  (await cookies()).delete(PENDING_CONNECT_COOKIE);
  redirect("/app/channels");
}
