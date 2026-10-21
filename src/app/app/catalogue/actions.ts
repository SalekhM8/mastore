"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createPendingListing, getProductForListing } from "@/db/catalogue";
import { getChannelAccount } from "@/db/channel-accounts";
import { enqueueListingCreateJob } from "@/db/push-jobs";
import type { ListingDraft } from "@/domain/channels/types";
import { OWN_FIELDS } from "@/domain/listings/own-fields";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { enrichProductFromChannels } from "@/jobs/enrich";
import { requestPushesOrRun } from "@/jobs/push";
import * as ops from "@/lib/operations/catalogue";
import { requireWorkspace } from "@/lib/workspace";

const ETSY_WHEN_MADE = [
  "made_to_order",
  "2020_2026",
  "2010_2019",
  "2007_2009",
  "before_2007",
  "2000_2006",
  "1990s",
  "1980s",
  "1970s",
  "1960s",
  "1950s",
  "1940s",
  "1930s",
  "1920s",
  "1910s",
  "1900s",
  "1800s",
  "1700s",
  "before_1700",
] as const;

const ProductForm = z.object({
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(20000),
  price: z.coerce.number().positive(),
  quantity: z.coerce.number().int().min(1).max(100000),
  condition: z.enum([
    "new",
    "new_other",
    "refurbished",
    "used_like_new",
    "used_very_good",
    "used_good",
    "used_acceptable",
    "for_parts",
  ]),
  brand: z.string().trim().max(65).optional(),
  colour: z.string().trim().max(40).optional(),
  size: z.string().trim().max(40).optional(),
  material: z.string().trim().max(60).optional(),
  cost: z.union([z.literal(""), z.coerce.number().min(0)]).optional(),
  sku: z.string().trim().max(80).optional(),
  barcode: z.string().trim().max(20).optional(),
  asin: z.string().trim().max(10).optional(),
  etsy_taxonomy_id: z.union([z.literal(""), z.coerce.number().int().positive()]).optional(),
  etsy_who_made: z.enum(["", "i_did", "collective", "someone_else"]).optional(),
  etsy_is_supply: z.enum(["", "true", "false"]).optional(),
  etsy_when_made: z.enum(["", ...ETSY_WHEN_MADE]).optional(),
  tiktok_category_id: z.string().trim().max(30).regex(/^\d*$/).optional(),
  depop_department: z.string().trim().max(40).optional(),
  depop_product_type: z.string().trim().max(60).optional(),
  photos: z.string().optional(),
});

/** The form's field names in the seller's words, for "Check: Price, Stock". */
const FIELD_LABEL: Record<string, string> = {
  title: "Title",
  description: "Description",
  price: "Price",
  quantity: "Stock",
  condition: "Condition",
  brand: "Brand",
  colour: "Colour",
  size: "Size",
  material: "Material",
  cost: "Cost price",
  sku: "SKU",
  barcode: "Barcode",
  asin: "ASIN",
  etsy_taxonomy_id: "Etsy category",
  etsy_who_made: "Etsy: who made it",
  etsy_is_supply: "Etsy: finished product or supply",
  etsy_when_made: "Etsy: when it was made",
  tiktok_category_id: "TikTok category",
  depop_department: "Depop department",
  depop_product_type: "Depop product type",
  photos: "Photos",
  item_type: "Type",
};

function checkFields(issues: readonly { path: readonly PropertyKey[] }[]): string {
  const names = [...new Set(issues.map((i) => String(i.path[0] ?? "")))].map((k) => FIELD_LABEL[k] ?? k);
  return `Check: ${names.join(", ")}.`;
}

function photoLines(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => /^https?:\/\//.test(x));
}

export async function createProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = ProductForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    redirect(`/app/catalogue/new?error=${encodeURIComponent(checkFields(parsed.error.issues))}`);
  }
  const f = parsed.data;
  const attributes: Record<string, string> = {
    ...(f.asin ? { asin: f.asin.toUpperCase() } : {}),
    ...(f.etsy_taxonomy_id ? { etsy_taxonomy_id: String(f.etsy_taxonomy_id) } : {}),
    ...(f.etsy_who_made ? { etsy_who_made: f.etsy_who_made } : {}),
    ...(f.etsy_is_supply ? { etsy_is_supply: f.etsy_is_supply } : {}),
    ...(f.etsy_when_made ? { etsy_when_made: f.etsy_when_made } : {}),
    ...(f.tiktok_category_id ? { tiktok_category_id: f.tiktok_category_id } : {}),
    ...(f.depop_department ? { depop_department: f.depop_department } : {}),
    ...(f.depop_product_type ? { depop_product_type: f.depop_product_type } : {}),
  };
  const { productId } = await ops.createProduct(
    { workspaceId: workspace.id, userId },
    {
      title: f.title,
      description: f.description,
      priceMinor: Math.round(f.price * 100),
      quantity: f.quantity,
      condition: f.condition,
      ...(f.brand ? { brand: f.brand } : {}),
      ...(f.colour ? { colour: f.colour } : {}),
      ...(f.size ? { size: f.size } : {}),
      ...(f.material ? { material: f.material } : {}),
      costMinor: f.cost === "" || f.cost === undefined ? null : Math.round(f.cost * 100),
      ...(f.sku ? { sku: f.sku } : {}),
      ...(f.barcode ? { barcode: f.barcode } : {}),
      photoUrls: photoLines(f.photos),
      attributes,
    },
  );
  revalidatePath("/app/catalogue");
  redirect(`/app/catalogue/${productId}`);
}

const PublishForm = z.object({ productId: z.string().uuid(), accountId: z.string().uuid() });

/** Publish a product to one connected channel account. Queues a listing_create push; runs inline if the runner is away. */
const PHOTO_REQUIRED = new Set(["ebay", "etsy", "tiktok", "depop"]);

export async function publishToChannel(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = PublishForm.safeParse({ productId: formData.get("productId"), accountId: formData.get("accountId") });
  if (!parsed.success)
    redirect("/app/catalogue?error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  const back = `/app/catalogue/${parsed.data.productId}`;
  // An imported product may still be missing photos or a description that its source listing has.
  await enrichProductFromChannels(workspace.id, parsed.data.productId).catch(() => undefined);
  const product = await getProductForListing(workspace.id, parsed.data.productId);
  const account = await getChannelAccount(parsed.data.accountId);
  if (!product || !account || account.workspace_id !== workspace.id)
    redirect(`${back}?error=That+product+or+marketplace+could+not+be+found.+Refresh+the+page+and+try+again.`);
  if (product.on_hand <= 0)
    redirect(`${back}?error=${encodeURIComponent("Nothing in stock to list. Add stock first.")}`);

  // These marketplaces refuse a listing without a photo; say so here instead of after a round trip.
  if (product.photo_urls.length === 0 && PHOTO_REQUIRED.has(account.channel)) {
    redirect(
      `${back}?error=${encodeURIComponent(`${CHANNEL_LABEL[account.channel]} needs at least one photo. Add a photo in Edit details, then publish.`)}`,
    );
  }
  if (account.channel === "etsy") {
    const a = product.attributes;
    const missing = [
      !a.etsy_taxonomy_id ? "category" : null,
      !a.etsy_who_made ? "who made it" : null,
      !a.etsy_is_supply ? "whether it is a finished product or a supply" : null,
      !a.etsy_when_made ? "when it was made" : null,
    ].filter(Boolean);
    if (missing.length) {
      redirect(
        `${back}?error=${encodeURIComponent(`Etsy needs: ${missing.join(", ")}. Add them under Etsy in Edit details, then publish.`)}`,
      );
    }
  }
  const asin = typeof product.attributes.asin === "string" ? product.attributes.asin.trim() : "";
  const draft: ListingDraft = {
    sku: product.sku,
    title: product.title,
    description: product.description || product.title,
    priceMinor: Number(product.base_price_minor),
    quantity: product.on_hand,
    condition: (product.condition ?? "used_very_good") as ListingDraft["condition"],
    photoUrls: product.photo_urls,
    ...(product.brand ? { brand: product.brand } : {}),
    // Identifiers a marketplace may need to match its own catalogue (Amazon needs one of them).
    attributes: {
      ...(product.barcode ? { barcode: product.barcode } : {}),
      ...(asin ? { asin } : {}),
      ...Object.fromEntries(
        ["etsy_taxonomy_id", "etsy_who_made", "etsy_is_supply", "etsy_when_made"].flatMap((k) => {
          const v = product.attributes[k];
          return typeof v === "string" && v ? [[k, v]] : [];
        }),
      ),
      ...(typeof product.attributes.tiktok_category_id === "string" && product.attributes.tiktok_category_id
        ? { tiktok_category_id: product.attributes.tiktok_category_id }
        : {}),
      ...(typeof product.attributes.depop_department === "string" && product.attributes.depop_department
        ? { depop_department: product.attributes.depop_department }
        : {}),
      ...(typeof product.attributes.depop_product_type === "string" && product.attributes.depop_product_type
        ? { depop_product_type: product.attributes.depop_product_type }
        : {}),
    },
  };
  const listingId = await createPendingListing({
    workspaceId: workspace.id,
    channelAccountId: account.id,
    skuId: product.sku_id,
    priceMinor: draft.priceMinor,
    quantity: draft.quantity,
    titleSnapshot: product.title,
  });
  const jobId = await enqueueListingCreateJob({
    workspaceId: workspace.id,
    channelAccountId: account.id,
    channelListingId: listingId,
    draft,
    quantity: draft.quantity,
    ledgerSeq: Number(product.last_event_seq),
  });
  const r = await requestPushesOrRun([jobId]);
  revalidatePath(back);
  const label = CHANNEL_LABEL[account.channel];
  redirect(
    `${back}?notice=${encodeURIComponent(r.ran > 0 ? `${label}: publish finished. See the listing status below.` : `${label}: publish queued.`)}`,
  );
}

const StockForm = z.object({ productId: z.string().uuid(), quantity: z.coerce.number().int().min(0).max(100000) });

/** Set the SKU's stock to an exact number. The ledger records the difference and fans out to every managed listing. */
export async function setStock(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = StockForm.safeParse({ productId: formData.get("productId"), quantity: formData.get("quantity") });
  if (!parsed.success)
    redirect("/app/catalogue?error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  const back = `/app/catalogue/${parsed.data.productId}`;
  let r: Awaited<ReturnType<typeof ops.setStock>>;
  try {
    r = await ops.setStock({ workspaceId: workspace.id, userId }, parsed.data.productId, parsed.data.quantity);
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${back}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  const switched = r.madeStocked
    ? " It is now a stocked item, because you have more than 1. Change this under Edit details."
    : "";
  revalidatePath(back);
  if (r.unchanged) redirect(`${back}?notice=${encodeURIComponent(`Stock already at that number.${switched}`)}`);
  redirect(
    `${back}?notice=${encodeURIComponent(`Stock set to ${r.onHand}. ${r.updates} marketplace update${r.updates === 1 ? "" : "s"} sent.${switched}`)}`,
  );
}

const EditForm = z.object({
  productId: z.string().uuid(),
  title: z.string().trim().min(1).max(80),
  description: z.string().trim().max(20000).default(""),
  price: z.coerce.number().positive(),
  condition: z.enum([
    "new",
    "new_other",
    "refurbished",
    "used_like_new",
    "used_very_good",
    "used_good",
    "used_acceptable",
    "for_parts",
  ]),
  brand: z.string().trim().max(65).optional(),
  colour: z.string().trim().max(40).optional(),
  size: z.string().trim().max(40).optional(),
  material: z.string().trim().max(60).optional(),
  cost: z.union([z.literal(""), z.coerce.number().min(0)]).optional(),
  barcode: z.string().trim().max(20).optional(),
  asin: z.string().trim().max(10).optional(),
  etsy_taxonomy_id: z.union([z.literal(""), z.coerce.number().int().positive()]).optional(),
  etsy_who_made: z.enum(["", "i_did", "collective", "someone_else"]).optional(),
  etsy_is_supply: z.enum(["", "true", "false"]).optional(),
  etsy_when_made: z.enum(["", ...ETSY_WHEN_MADE]).optional(),
  tiktok_category_id: z.string().trim().max(30).regex(/^\d*$/).optional(),
  depop_department: z.string().trim().max(40).optional(),
  depop_product_type: z.string().trim().max(60).optional(),
  photos: z.string().optional(),
  item_type: z.enum(["unique", "stocked"]).optional(),
});

/** Edit the product once; every live listing gets the changed fields. */
export async function updateProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = EditForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    const id = String(formData.get("productId") ?? "");
    redirect(`/app/catalogue/${id}/edit?error=${encodeURIComponent(checkFields(parsed.error.issues))}`);
  }
  const f = parsed.data;
  const back = `/app/catalogue/${f.productId}`;
  // "Send these changes to": a shop left unticked keeps its own title, price or description from now on.
  const sendTo = formData.has("send_to_shown") ? new Set(formData.getAll("send_to").map(String)) : null;
  let r: Awaited<ReturnType<typeof ops.updateProduct>>;
  try {
    r = await ops.updateProduct(
      { workspaceId: workspace.id, userId },
      f.productId,
      {
        title: f.title,
        description: f.description,
        priceMinor: Math.round(f.price * 100),
        condition: f.condition,
        brand: f.brand ?? "",
        colour: f.colour ?? "",
        size: f.size ?? "",
        material: f.material ?? "",
        costMinor: f.cost === "" || f.cost === undefined ? null : Math.round(f.cost * 100),
        barcode: f.barcode ?? "",
        photoUrls: photoLines(f.photos),
        ...(f.item_type ? { itemType: f.item_type } : {}),
      },
      sendTo,
    );
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${back}/edit?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath(back);
  if (!r.changed)
    redirect(`${back}?notice=${encodeURIComponent("Saved. Nothing that the marketplaces show was changed.")}`);
  redirect(
    `${back}?notice=${encodeURIComponent(`Saved. ${r.updated} listing${r.updated === 1 ? "" : "s"} updated${r.kept > 0 ? `, ${r.kept} kept as ${r.kept === 1 ? "it was" : "they were"}` : ""}.`)}`,
  );
}

const FollowForm = z.object({
  productId: z.string().uuid(),
  listingId: z.string().uuid(),
  field: z.enum(OWN_FIELDS),
});

const FIELD_WORD: Record<(typeof OWN_FIELDS)[number], string> = {
  title: "title",
  price: "price",
  description: "description",
};

/** One listing follows the product again for one field, and gets Mastore's value now. */
export async function followMastore(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = FollowForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success)
    redirect("/app/catalogue?error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  const f = parsed.data;
  const back = `/app/catalogue/${f.productId}`;
  let label: string;
  try {
    ({ label } = await ops.followMastore({ workspaceId: workspace.id, userId }, f.productId, f.listingId, f.field));
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${back}?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(`${label} now uses the product's ${FIELD_WORD[f.field]}.`)}#listed-on`);
}

const OwnForm = z.object({
  productId: z.string().uuid(),
  listingId: z.string().uuid(),
  price: z.string().trim().optional(),
  // Marketplace titles can be longer than Mastore's own (Amazon catalogue titles); length is checked only when changed.
  title: z.string().trim().max(500).optional(),
  current_price: z.string().optional(),
  current_title: z.string().optional(),
});

/** Sets this one marketplace's own price and/or title; the product and other marketplaces stay put. */
export async function setListingOwn(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = OwnForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    const pid = String(formData.get("productId") ?? "");
    redirect(
      `${/^[0-9a-f-]{36}$/.test(pid) ? `/app/catalogue/${pid}` : "/app/catalogue"}?error=${encodeURIComponent("That change could not be saved. Check the price and title and try again.")}#listed-on`,
    );
  }
  const f = parsed.data;
  const back = `/app/catalogue/${f.productId}`;
  const price = f.price ? Number(f.price.replace(/[£,\s]/g, "")) : undefined;
  if (price !== undefined && !(Number.isFinite(price) && price > 0)) {
    redirect(`${back}?error=${encodeURIComponent("Enter a price like 45 or 44.99.")}#listed-on`);
  }
  const priceMinor = price !== undefined ? Math.round(price * 100) : undefined;
  const values = {
    ...(priceMinor !== undefined && String(priceMinor) !== f.current_price ? { priceMinor } : {}),
    ...(f.title && f.title !== (f.current_title ?? "").trim() ? { title: f.title } : {}),
  };
  if (Object.keys(values).length === 0) redirect(`${back}#listed-on`);
  let label: string;
  try {
    ({ label } = await ops.setListingOwn({ workspaceId: workspace.id, userId }, f.productId, f.listingId, values));
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${back}?error=${encodeURIComponent(e.message)}#listed-on`);
    throw e;
  }
  revalidatePath(back);
  redirect(
    `${back}?notice=${encodeURIComponent(
      `${label} only: ${[
        ...(values.priceMinor !== undefined ? [`price set to £${(values.priceMinor / 100).toFixed(2)}`] : []),
        ...(values.title ? ["title changed"] : []),
      ].join(", ")}. Your product and other marketplaces are unchanged.`,
    )}#listed-on`,
  );
}

const RemoveForm = z.object({ productId: z.string().uuid(), confirm: z.literal("on") });

/** End the item on every marketplace it is live on, then archive it here. Stock history is kept. */
export async function removeProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = RemoveForm.safeParse({ productId: formData.get("productId"), confirm: formData.get("confirm") });
  if (!parsed.success)
    redirect(
      `/app/catalogue/${String(formData.get("productId") ?? "")}?error=${encodeURIComponent("Tick the box to confirm removal.")}`,
    );
  let r: Awaited<ReturnType<typeof ops.removeProduct>>;
  try {
    r = await ops.removeProduct({ workspaceId: workspace.id, userId }, parsed.data.productId);
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`/app/catalogue?error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue?notice=${encodeURIComponent(`${r.title} removed. ${r.ending} listing${r.ending === 1 ? "" : "s"} being ended. You can restore it from Removed for 30 days.`)}`,
  );
}

const ListingForm = z.object({ productId: z.string().uuid(), listingId: z.string().uuid() });

function listingForm(formData: FormData) {
  const parsed = ListingForm.safeParse({ productId: formData.get("productId"), listingId: formData.get("listingId") });
  if (!parsed.success)
    redirect("/app/catalogue?error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  return { ...parsed.data, back: `/app/catalogue/${parsed.data.productId}` };
}

/** End this product on one marketplace only. Stock and the other marketplaces stay as they are. */
export async function endListing(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const f = listingForm(formData);
  if (formData.get("confirm") !== "on") {
    redirect(`${f.back}?error=${encodeURIComponent("Tick the box to confirm ending this listing.")}#listed-on`);
  }
  let label: string;
  try {
    ({ label } = await ops.endListing({ workspaceId: workspace.id, userId }, f.productId, f.listingId));
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${f.back}?error=${encodeURIComponent(e.message)}#listed-on`);
    throw e;
  }
  revalidatePath(f.back);
  redirect(
    `${f.back}?notice=${encodeURIComponent(`Ending on ${label}. Your stock and other marketplaces are unchanged. You can publish to ${label} again later.`)}#listed-on`,
  );
}

/** "Try again" on a failed listing. */
export async function retryListing(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const f = listingForm(formData);
  let r: Awaited<ReturnType<typeof ops.retryListing>>;
  try {
    r = await ops.retryListing({ workspaceId: workspace.id, userId }, f.productId, f.listingId);
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${f.back}?error=${encodeURIComponent(e.message)}#listed-on`);
    throw e;
  }
  revalidatePath(f.back);
  if (r.blocked) redirect(`${f.back}?error=${encodeURIComponent(`Not sent. ${r.blocked}`)}#sell-on`);
  redirect(
    `${f.back}?notice=${encodeURIComponent(r.republished ? `Publishing to ${r.label}.` : `${r.label}: sending the current stock again. The row below updates by itself.`)}#listed-on`,
  );
}

/** Start syncing one listing that was already on a marketplace before Mastore. */
export async function startSyncing(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const f = listingForm(formData);
  let r: Awaited<ReturnType<typeof ops.startSyncingListing>>;
  try {
    r = await ops.startSyncingListing({ workspaceId: workspace.id, userId }, f.productId, f.listingId);
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`${f.back}?error=${encodeURIComponent(e.message)}#listed-on`);
    throw e;
  }
  revalidatePath(f.back);
  redirect(
    `${f.back}?notice=${encodeURIComponent(`Mastore now keeps ${r.label} in sync. It is being set to ${r.quantity} in stock.`)}#listed-on`,
  );
}

/** Bring back a removed product. It is not relisted anywhere. */
export async function restoreProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const id = String(formData.get("productId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id))
    redirect("/app/catalogue?view=removed&error=That+product+could+not+be+found.+Refresh+the+page+and+try+again.");
  let r: Awaited<ReturnType<typeof ops.restoreProduct>>;
  try {
    r = await ops.restoreProduct({ workspaceId: workspace.id, userId }, id);
  } catch (e) {
    if (e instanceof ops.OperationError) redirect(`/app/catalogue?view=removed&error=${encodeURIComponent(e.message)}`);
    throw e;
  }
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue/${id}?notice=${encodeURIComponent(`${r.title} restored. It is not listed anywhere yet: set the stock, then publish it where you want to sell it.`)}`,
  );
}
