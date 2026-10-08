"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getChannelAccount, mergeAccountSettings } from "@/db/channel-accounts";
import { requireWorkspace } from "@/lib/workspace";

const Ebay = z.object({
  ebay_shippingService: z.string().regex(/^UK_[A-Za-z0-9_]+$/),
  ebay_shippingCost: z.coerce.number().min(0).max(1000),
  ebay_dispatchDays: z.enum(["0", "1", "2", "3", "4", "5", "10"]),
  ebay_returns: z.enum(["none", "14_Buyer", "30_Buyer", "30_Seller", "60_Seller"]),
  ebay_postalCode: z.string().trim().max(10).optional(),
});
const Etsy = z.object({
  etsy_who_made: z.enum(["i_did", "collective", "someone_else"]),
  etsy_is_supply: z.enum(["false", "true"]),
  etsy_when_made: z.string().regex(/^[a-z0-9_]+$/),
});

/** Shop-level defaults, asked once per connected shop and reused on every product. */
export async function saveShopDefaults(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const id = String(formData.get("accountId") ?? "");
  const row = /^[0-9a-f-]{36}$/.test(id) ? await getChannelAccount(id) : null;
  if (!row || row.workspace_id !== workspace.id) redirect("/app/channels?error=Account+not+found");
  const back = `/app/channels/${id}/settings`;
  const raw = Object.fromEntries(formData.entries());
  let defaults: Record<string, string>;
  if (row.channel === "ebay") {
    const f = Ebay.safeParse(raw);
    if (!f.success) redirect(`${back}?error=${encodeURIComponent("Check the postage and returns settings.")}`);
    const [days, paidBy] = f.data.ebay_returns === "none" ? ["", ""] : f.data.ebay_returns.split("_");
    defaults = {
      ebay_shippingService: f.data.ebay_shippingService,
      ebay_shippingCostMinor: String(Math.round(f.data.ebay_shippingCost * 100)),
      ebay_dispatchDays: f.data.ebay_dispatchDays,
      ebay_returnsAccepted: f.data.ebay_returns === "none" ? "false" : "true",
      ...(days ? { ebay_returnsWithin: `Days_${days}`, ebay_returnsPaidBy: paidBy as string } : {}),
      ...(f.data.ebay_postalCode ? { ebay_postalCode: f.data.ebay_postalCode.toUpperCase() } : {}),
    };
  } else if (row.channel === "etsy") {
    const f = Etsy.safeParse(raw);
    if (!f.success) redirect(`${back}?error=${encodeURIComponent("Answer all three questions.")}`);
    defaults = f.data;
  } else {
    redirect("/app/channels");
  }
  await mergeAccountSettings(id, { defaults: { ...((row.account_settings.defaults as object) ?? {}), ...defaults } });
  revalidatePath("/app/channels");
  const next = String(formData.get("next") ?? "");
  redirect(
    next.startsWith("/app/")
      ? next
      : `/app/channels?notice=${encodeURIComponent("Shop settings saved. Every product uses them.")}`,
  );
}
