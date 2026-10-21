"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseSizeCm } from "@/connectors/tiktok";
import { getChannelAccount, mergeAccountSettings } from "@/db/channel-accounts";
import { requireWorkspace } from "@/lib/workspace";

const Price = z.object({
  price_adjust_type: z.enum(["none", "percent", "fixed"]),
  price_adjust_value: z.coerce.number().min(-90).max(500).default(0),
  price_round: z.enum(["none", "99"]),
  stock_buffer: z.coerce.number().int().min(0).max(50).default(0),
});

const Ebay = z.object({
  ebay_shippingService: z.string().regex(/^UK_[A-Za-z0-9_]+$/),
  ebay_shippingCost: z.coerce.number().min(0).max(1000),
  ebay_dispatchDays: z.enum(["0", "1", "2", "3", "4", "5", "10"]),
  ebay_returns: z.enum(["none", "14_Buyer", "30_Buyer", "30_Seller", "60_Seller"]),
  ebay_postalCode: z.string().trim().max(10).optional(),
});
const TikTok = z.object({
  tiktok_weight_kg: z.coerce.number().positive().max(100),
  tiktok_size_cm: z
    .string()
    .trim()
    .refine((v) => parseSizeCm(v) !== null),
});

const Etsy = z.object({
  etsy_who_made: z.enum(["i_did", "collective", "someone_else"]),
  etsy_is_supply: z.enum(["false", "true"]),
  etsy_when_made: z.string().regex(/^[a-z0-9_]+$/),
});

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
  const raw = Object.fromEntries(formData.entries());
  const price = Price.safeParse(raw);
  if (!price.success) redirect(`${back}error=${encodeURIComponent("Check the price rule.")}`);
  const priceDefaults = {
    price_adjust_type: price.data.price_adjust_type,
    // Percent as entered; fixed amounts in pence.
    price_adjust_value: String(
      price.data.price_adjust_type === "fixed"
        ? Math.round(price.data.price_adjust_value * 100)
        : price.data.price_adjust_value,
    ),
    price_round: price.data.price_round,
    stock_buffer: String(price.data.stock_buffer),
  };
  let defaults: Record<string, string>;
  if (row.channel === "ebay") {
    const f = Ebay.safeParse(raw);
    if (!f.success) redirect(`${back}error=${encodeURIComponent("Check the postage and returns settings.")}`);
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
    if (!f.success) redirect(`${back}error=${encodeURIComponent("Answer all three questions.")}`);
    defaults = f.data;
  } else if (row.channel === "tiktok") {
    const f = TikTok.safeParse(raw);
    if (!f.success)
      redirect(
        `${back}error=${encodeURIComponent("Enter a parcel weight in kg (for example 0.5) and a size in cm (for example 30 x 20 x 5).")}`,
      );
    defaults = { tiktok_weight_kg: String(f.data.tiktok_weight_kg), tiktok_size_cm: f.data.tiktok_size_cm };
  } else {
    defaults = {};
  }
  await mergeAccountSettings(id, {
    defaults: { ...((row.account_settings.defaults as object) ?? {}), ...defaults, ...priceDefaults },
  });
  revalidatePath("/app/channels");
  redirect(
    next
      ? `${next}?notice=${encodeURIComponent("Shop settings saved.")}`
      : `/app/channels?notice=${encodeURIComponent("Shop settings saved. Every product uses them.")}`,
  );
}
