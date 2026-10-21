"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { disconnectAccount, getChannelAccount } from "@/db/channel-accounts";
import { logActivity } from "@/db/ops";
import { EVENTS, inngest } from "@/jobs/client";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { checkAccountHealth } from "@/jobs/health";
import { runImport } from "@/jobs/import";
import { pollOrdersForAccount, reconcileListingsForAccount } from "@/jobs/reconcile";
import { withContext } from "@/lib/log";
import { supabaseServer } from "@/lib/supabase/server";
import { requireOwner, requireWorkspace } from "@/lib/workspace";

const ToggleForm = z.object({ accountId: z.string().uuid(), enabled: z.enum(["0", "1"]) });
const AccountForm = z.object({ accountId: z.string().uuid() });

/** Pause or resume one shop. Off stops Mastore sending changes there; on catches it up with later changes. */
export async function setSyncEnabled(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner();
  const parsed = ToggleForm.safeParse({ accountId: formData.get("accountId"), enabled: formData.get("enabled") });
  if (!parsed.success)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const supabase = await supabaseServer();
  const { error } = await supabase
    .from("channel_accounts")
    .update({ sync_enabled: parsed.data.enabled === "1" })
    .eq("id", parsed.data.accountId)
    .eq("workspace_id", workspace.id);
  if (error) redirect(`/app/channels?error=${encodeURIComponent("Could not update the account.")}`);
  revalidatePath("/app/channels");
}

/** Why an import did not run, in the seller's words, with what to do next. */
function importSkippedMessage(label: string, reason: string): string {
  if (reason === "refresh_failed" || reason === "no_credentials")
    return `${label} no longer accepts Mastore's sign-in, so nothing was imported. Reconnect ${label}, then import again.`;
  if (reason === "no_connector") return `Mastore can't import from ${label} yet.`;
  return `The import from ${label} did not run. Try again in a few minutes.`;
}

/**
 * Import the account's listings. Queued on the job runner; if the runner cannot be reached
 * (local development without it) the import runs inline so the seller still gets a result.
 */
export async function importListingsAction(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const row = await getChannelAccount(parsed.data.accountId);
  if (!row || row.workspace_id !== workspace.id)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const log = withContext({ workspaceId: workspace.id, channel: row.channel, channelAccountId: row.id });
  try {
    await inngest.send({
      name: EVENTS.importRequested,
      data: { channelAccountId: row.id, workspaceId: workspace.id, channel: row.channel },
    });
    log.info("import queued");
    redirect(`/app/channels?notice=${encodeURIComponent("Import started. This page updates as it runs.")}`);
  } catch (e) {
    if (
      e &&
      typeof e === "object" &&
      "digest" in e &&
      String((e as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")
    )
      throw e;
    log.warn({ err: e }, "job runner unreachable, importing inline");
  }
  const result = await runImport(row);
  const msg =
    "pages" in result
      ? `Imported ${result.seen} listings, ${result.created} new products.`
      : importSkippedMessage(CHANNEL_LABEL[row.channel], result.skipped);
  revalidatePath("/app/channels");
  redirect(`/app/channels?notice=${encodeURIComponent(msg)}`);
}

/** Pull recent orders for one account right now. The scheduled poll does this every five minutes. */
export async function checkOrdersNow(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const row = await getChannelAccount(parsed.data.accountId);
  if (!row || row.workspace_id !== workspace.id)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const r = await pollOrdersForAccount(row);
  const l = row.sync_enabled ? await reconcileListingsForAccount(row) : null;
  const h = await checkAccountHealth(row);
  revalidatePath("/app/channels");
  revalidatePath("/app/catalogue");
  const why = (reason: string) =>
    reason === "rate_limited"
      ? "the marketplace asked Mastore to slow down for a moment; it tries again by itself"
      : reason === "refresh_failed" || reason === "auth_revoked"
        ? "the marketplace no longer accepts Mastore's sign-in, so reconnect it"
        : "the marketplace did not answer; Mastore tries again by itself";
  const orders =
    "skipped" in r
      ? `Orders not checked: ${why(r.skipped)}.`
      : `Orders checked (${r.events} recent line${r.events === 1 ? "" : "s"}).`;
  const listings =
    l === null
      ? ""
      : "skipped" in l
        ? ` Listings not checked: ${why(l.skipped)}.`
        : ` ${l.checked} listing${l.checked === 1 ? "" : "s"} checked${l.followed ? `, ${l.followed} changed on the marketplace and followed` : ""}${l.corrected ? `, ${l.corrected} corrected` : ""}.`;
  const health =
    "skipped" in h
      ? ""
      : h.ok
        ? " Every check passed."
        : ` Problem: ${h.failed.map((f) => `can't ${f.label}`).join(", ")}.`;
  redirect(
    `/app/channels?${"ok" in h && !h.ok ? "error" : "notice"}=${encodeURIComponent(orders + listings + health)}`,
  );
}

/** Stop syncing an account and forget its credentials. Its listings stay live on the marketplace. */
export async function disconnectAction(formData: FormData): Promise<void> {
  const { workspace } = await requireOwner();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const row = await getChannelAccount(parsed.data.accountId);
  if (!row || row.workspace_id !== workspace.id)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const label = CHANNEL_LABEL[row.channel];
  const done = await disconnectAccount(workspace.id, row.id);
  if (!done) redirect(`/app/channels?error=${encodeURIComponent(`${label} was already disconnected.`)}`);
  await logActivity({
    workspaceId: workspace.id,
    channelAccountId: row.id,
    message: `${label} account ${row.display_name} disconnected. Its listings stay live on ${label}; Mastore no longer updates them.`,
  });
  revalidatePath("/app/channels");
  revalidatePath("/app/catalogue");
  redirect(
    `/app/channels?notice=${encodeURIComponent(`${label} disconnected. Your listings are still live on ${label}, and Mastore no longer updates them.`)}`,
  );
}
