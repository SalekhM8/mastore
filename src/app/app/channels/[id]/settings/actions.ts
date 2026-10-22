"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getChannelAccount } from "@/db/channel-accounts";
import { OperationError } from "@/lib/operations/catalogue";
import { saveShopSettings } from "@/lib/operations/channels";
import { requireWorkspace } from "@/lib/workspace";

/** Where to return after saving: a path inside the app only, never another site. */
function safeNext(raw: FormDataEntryValue | null): string | null {
  const next = typeof raw === "string" ? raw : "";
  return /^\/app\/[A-Za-z0-9/_-]*$/.test(next) && !next.includes("//") ? next : null;
}

/** Shop-level defaults, asked once per connected shop and reused on every product. */
export async function saveShopDefaults(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const id = String(formData.get("accountId") ?? "");
  const row = /^[0-9a-f-]{36}$/.test(id) ? await getChannelAccount(id) : null;
  if (!row || row.workspace_id !== workspace.id)
    redirect("/app/channels?error=That+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.");
  const next = safeNext(formData.get("next"));
  // An error keeps the seller on this page, still headed back to where they came from.
  const back = `/app/channels/${id}/settings?${next ? `next=${encodeURIComponent(next)}&` : ""}`;
  try {
    await saveShopSettings({ workspaceId: workspace.id }, id, Object.fromEntries(formData.entries()));
  } catch (e) {
    if (e instanceof OperationError) redirect(`${back}error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/app/channels");
  redirect(
    next
      ? `${next}?notice=${encodeURIComponent("Shop settings saved.")}`
      : `/app/channels?notice=${encodeURIComponent("Shop settings saved. Every product uses them.")}`,
  );
}
