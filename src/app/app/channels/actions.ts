"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { OperationError } from "@/lib/operations/catalogue";
import * as ops from "@/lib/operations/channels";
import { requireOwner, requireWorkspace } from "@/lib/workspace";

const ToggleForm = z.object({ accountId: z.string().uuid(), enabled: z.enum(["0", "1"]) });
const AccountForm = z.object({ accountId: z.string().uuid() });
const NOT_FOUND = "/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.";

/** The operation's own words for a problem the seller can fix; anything else is a real error. */
async function orBack<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof OperationError) redirect(`/app/channels?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
}

/** Pause or resume one shop. Off stops automatic stock changes going there. */
export async function setSyncEnabled(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireOwner();
  const parsed = ToggleForm.safeParse({ accountId: formData.get("accountId"), enabled: formData.get("enabled") });
  if (!parsed.success) redirect(NOT_FOUND);
  const enabled = parsed.data.enabled === "1";
  await orBack(() => ops.setSyncEnabled({ workspaceId: workspace.id, userId }, parsed.data.accountId, enabled));
  revalidatePath("/app/channels");
  redirect(`/app/channels?notice=${encodeURIComponent(ops.syncSwitchMessage(enabled))}`);
}

/** Import the account's listings (queued, or inline when the job runner is away). */
export async function importListingsAction(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success) redirect(NOT_FOUND);
  const msg = await orBack(() => ops.importListings({ workspaceId: workspace.id, userId }, parsed.data.accountId));
  revalidatePath("/app/channels");
  redirect(`/app/channels?notice=${encodeURIComponent(msg)}`);
}

/** "Check this shop now": orders, listings and the shop's health, right now. */
export async function checkOrdersNow(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success) redirect(NOT_FOUND);
  const r = await orBack(() => ops.checkShopNow({ workspaceId: workspace.id, userId }, parsed.data.accountId));
  revalidatePath("/app/channels");
  revalidatePath("/app/catalogue");
  redirect(`/app/channels?${r.ok ? "notice" : "error"}=${encodeURIComponent(r.text)}`);
}

/** Stop syncing an account and forget its credentials. Its listings stay live on the marketplace. */
export async function disconnectAction(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireOwner();
  const parsed = AccountForm.safeParse({ accountId: formData.get("accountId") });
  if (!parsed.success) redirect(NOT_FOUND);
  const msg = await orBack(() => ops.disconnectShop({ workspaceId: workspace.id, userId }, parsed.data.accountId));
  revalidatePath("/app/channels");
  revalidatePath("/app/catalogue");
  redirect(`/app/channels?notice=${encodeURIComponent(msg)}`);
}
