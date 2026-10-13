"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createPendingListing, createProductWithSku, getProductForListing } from "@/db/catalogue";
import { getChannelAccount } from "@/db/channel-accounts";
import { db, db as dbClient, json } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import { addOwnFields, getListing, liveListingsForSku, mastoreValuesForListing, removeOwnField } from "@/db/listings";
import { logActivity } from "@/db/ops";
import { enqueueListingCreateJob, enqueueListingUpdateJob, enqueueStockJob } from "@/db/push-jobs";
import type { ListingDraft } from "@/domain/channels/types";
import { manualKey } from "@/domain/ledger/idempotency";
import { fieldsTouched, OWN_FIELDS, withoutOwn } from "@/domain/listings/own-fields";
import { priceFor, ruleFrom } from "@/domain/pricing/rules";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { enrichProductFromChannels } from "@/jobs/enrich";
import { requestPushesOrRun } from "@/jobs/push";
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

function generatedSku(): string {
  return `MAS-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export async function createProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = ProductForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    redirect(
      `/app/catalogue/new?error=${encodeURIComponent(`Check: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`)}`,
    );
  }
  const f = parsed.data;
  const sku = f.sku && f.sku.length > 0 ? f.sku : generatedSku();
  const photoUrls = (f.photos ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//.test(s));

  const { productId, skuId } = await createProductWithSku({
    workspaceId: workspace.id,
    title: f.title,
    itemType: f.quantity <= 1 ? "unique" : "stocked",
    priceMinor: Math.round(f.price * 100),
    sku,
    condition: f.condition,
    attributes: {
      ...(f.colour ? { colour: f.colour } : {}),
      ...(f.size ? { size: f.size } : {}),
      ...(f.material ? { material: f.material } : {}),
      ...(f.asin ? { asin: f.asin.toUpperCase() } : {}),
      ...(f.etsy_taxonomy_id ? { etsy_taxonomy_id: String(f.etsy_taxonomy_id) } : {}),
      ...(f.etsy_who_made ? { etsy_who_made: f.etsy_who_made } : {}),
      ...(f.etsy_is_supply ? { etsy_is_supply: f.etsy_is_supply } : {}),
      ...(f.etsy_when_made ? { etsy_when_made: f.etsy_when_made } : {}),
      ...(f.tiktok_category_id ? { tiktok_category_id: f.tiktok_category_id } : {}),
      ...(f.depop_department ? { depop_department: f.depop_department } : {}),
      ...(f.depop_product_type ? { depop_product_type: f.depop_product_type } : {}),
    },
  });
  const sql = db();
  await sql`update public.products set description = ${f.description}, brand = ${f.brand ?? null},
            cost_minor = ${f.cost === "" || f.cost === undefined ? null : Math.round(f.cost * 100)} where id = ${productId}`;
  if (f.barcode) await sql`update public.skus set barcode = ${f.barcode} where id = ${skuId}`;
  for (const [i, url] of photoUrls.entries()) {
    await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path) values (${workspace.id}, ${productId}, ${i}, ${url})`;
  }
  await applyLedgerEvent({
    workspaceId: workspace.id,
    skuId,
    kind: "restock",
    quantityDelta: f.quantity,
    idempotencyKey: manualKey({ userId, skuId, action: "restock", clientId: "initial" }),
    actor: `user:${userId}`,
    metadata: { reason: "created in Mastore" },
  });
  await logActivity({ workspaceId: workspace.id, skuId, message: `Added ${f.title} with ${f.quantity} in stock.` });
  revalidatePath("/app/catalogue");
  redirect(`/app/catalogue/${productId}`);
}

const PublishForm = z.object({ productId: z.string().uuid(), accountId: z.string().uuid() });

/** Publish a product to one connected channel account. Queues a listing_create push; runs inline if the runner is away. */
const PHOTO_REQUIRED = new Set(["ebay", "etsy", "tiktok", "depop"]);

export async function publishToChannel(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = PublishForm.safeParse({ productId: formData.get("productId"), accountId: formData.get("accountId") });
  if (!parsed.success) redirect("/app/catalogue?error=Bad+request");
  const back = `/app/catalogue/${parsed.data.productId}`;
  // An imported product may still be missing photos or a description that its source listing has.
  await enrichProductFromChannels(workspace.id, parsed.data.productId).catch(() => undefined);
  const product = await getProductForListing(workspace.id, parsed.data.productId);
  const account = await getChannelAccount(parsed.data.accountId);
  if (!product || !account || account.workspace_id !== workspace.id) redirect(`${back}?error=Not+found`);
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
  if (!parsed.success) redirect("/app/catalogue?error=Bad+request");
  const back = `/app/catalogue/${parsed.data.productId}`;
  const product = await getProductForListing(workspace.id, parsed.data.productId);
  if (!product) redirect(`${back}?error=Not+found`);
  const delta = parsed.data.quantity - product.on_hand;
  if (delta === 0) redirect(`${back}?notice=${encodeURIComponent("Stock already at that number.")}`);
  const result = await applyLedgerEvent({
    workspaceId: workspace.id,
    skuId: product.sku_id,
    kind: delta > 0 ? "restock" : "manual_adjust",
    quantityDelta: delta,
    idempotencyKey: manualKey({
      userId,
      skuId: product.sku_id,
      action: delta > 0 ? "restock" : "adjust",
      clientId: `${Date.now()}`,
    }),
    actor: `user:${userId}`,
    metadata: { set_to: parsed.data.quantity },
  });
  await logActivity({
    workspaceId: workspace.id,
    skuId: product.sku_id,
    message: `${product.title}: stock set to ${result.on_hand}. ${result.job_ids.length} channel update${result.job_ids.length === 1 ? "" : "s"} queued.`,
  });
  const r = await requestPushesOrRun(result.job_ids);
  revalidatePath(back);
  redirect(
    `${back}?notice=${encodeURIComponent(`Stock set to ${result.on_hand}. ${result.job_ids.length} channel update${result.job_ids.length === 1 ? "" : "s"} ${r.sent > 0 ? "queued" : "sent"}.`)}`,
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
});

/** Edit the product once; every live listing gets the changed fields. */
export async function updateProduct(formData: FormData): Promise<void> {
  const { workspace } = await requireWorkspace();
  const parsed = EditForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) {
    const id = String(formData.get("productId") ?? "");
    redirect(
      `/app/catalogue/${id}/edit?error=${encodeURIComponent(`Check: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`)}`,
    );
  }
  const f = parsed.data;
  const back = `/app/catalogue/${f.productId}`;
  const product = await getProductForListing(workspace.id, f.productId);
  if (!product) redirect("/app/catalogue?error=Not+found");
  const priceMinor = Math.round(f.price * 100);
  const photoUrls = (f.photos ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//.test(s));
  const sql = db();
  await sql`update public.products set title = ${f.title}, description = ${f.description}, base_price_minor = ${priceMinor},
            condition = ${f.condition}, brand = ${f.brand ?? null},
            cost_minor = ${f.cost === "" || f.cost === undefined ? null : Math.round(f.cost * 100)},
            attributes = attributes || ${json(sql, { colour: f.colour || null, size: f.size || null, material: f.material || null })}
            where id = ${f.productId} and workspace_id = ${workspace.id}`;
  await sql`update public.skus set barcode = ${f.barcode || null} where id = ${product.sku_id}`;
  await sql`delete from public.product_photos where product_id = ${f.productId}`;
  for (const [i, url] of photoUrls.entries()) {
    await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path) values (${workspace.id}, ${f.productId}, ${i}, ${url})`;
  }
  // Only what the seller actually changed goes to the marketplaces. Sending unchanged fields would
  // overwrite content the seller wrote on the channel itself, such as an eBay description Mastore never imported.
  const changes: Record<string, unknown> = {
    ...(f.title !== product.title ? { title: f.title } : {}),
    ...(f.description && f.description !== product.description ? { description: f.description } : {}),
    ...(priceMinor !== Number(product.base_price_minor) ? { priceMinor } : {}),
    ...(f.condition !== product.condition ? { condition: f.condition } : {}),
    ...(f.brand && f.brand !== (product.brand ?? "") ? { brand: f.brand } : {}),
    ...(photoUrls.length && photoUrls.join("\n") !== product.photo_urls.join("\n") ? { photoUrls } : {}),
  };
  if (Object.keys(changes).length === 0) {
    revalidatePath(back);
    redirect(`${back}?notice=${encodeURIComponent("Saved. Nothing that the marketplaces show was changed.")}`);
  }
  const live = await liveListingsForSku(product.sku_id);
  // Each shop's price rule applies to a price change, so "Amazon +15%" stays true after edits.
  const settings = new Map(
    (
      await dbClient()<{ id: string; account_settings: Record<string, unknown> }[]>`
        select id, account_settings from public.channel_accounts where workspace_id = ${workspace.id}`
    ).map((r) => [r.id, r.account_settings]),
  );
  // "Send these changes to": a shop left unticked keeps its own title, price or description from now on.
  const chosen = formData.has("send_to_shown") ? new Set(formData.getAll("send_to").map(String)) : null;
  const jobIds: string[] = [];
  let keptOwn = 0;
  for (const l of live) {
    if (l.external_listing_id.startsWith("pending:")) continue;
    if (chosen && !chosen.has(l.id)) {
      await addOwnFields(l.id, fieldsTouched(changes));
      keptOwn++;
      continue;
    }
    const forShop = withoutOwn(changes, l.own_fields ?? []);
    if (Object.keys(forShop).length === 0) {
      keptOwn++;
      continue;
    }
    const rule = ruleFrom(settings.get(l.channel_account_id)?.defaults as Record<string, unknown> | undefined);
    const perShop = forShop.priceMinor !== undefined ? { ...forShop, priceMinor: priceFor(priceMinor, rule) } : forShop;
    jobIds.push(
      await enqueueListingUpdateJob({
        workspaceId: workspace.id,
        channelAccountId: l.channel_account_id,
        channelListingId: l.id,
        changes: perShop,
        quantity: product.on_hand,
        ledgerSeq: Number(product.last_event_seq),
      }),
    );
  }
  await logActivity({
    workspaceId: workspace.id,
    skuId: product.sku_id,
    message: `${f.title}: details updated. ${jobIds.length} listing${jobIds.length === 1 ? "" : "s"} being updated.`,
  });
  const r = await requestPushesOrRun(jobIds);
  revalidatePath(back);
  redirect(
    `${back}?notice=${encodeURIComponent(`Saved. ${jobIds.length} listing${jobIds.length === 1 ? "" : "s"} ${r.sent > 0 ? "queued for update" : "updated"}${keptOwn > 0 ? `, ${keptOwn} kept as ${keptOwn === 1 ? "it was" : "they were"}` : ""}.`)}`,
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
  const { workspace } = await requireWorkspace();
  const parsed = FollowForm.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) redirect("/app/catalogue?error=Not+found");
  const f = parsed.data;
  const back = `/app/catalogue/${f.productId}`;
  const product = await getProductForListing(workspace.id, f.productId);
  const listing = await getListing(f.listingId);
  const values = await mastoreValuesForListing(f.listingId);
  if (!product || !listing || !values || listing.workspace_id !== workspace.id || listing.sku_id !== product.sku_id) {
    redirect(`${back}?error=${encodeURIComponent("That listing was not found.")}`);
  }
  const account = await getChannelAccount(listing.channel_account_id);
  const label = account ? CHANNEL_LABEL[account.channel] : "This marketplace";
  await removeOwnField(listing.id, f.field);
  const change =
    f.field === "title"
      ? { title: values.title }
      : f.field === "price"
        ? { priceMinor: priceFor(values.basePriceMinor, ruleFrom(values.accountDefaults)) }
        : { description: values.description };
  const jobId = await enqueueListingUpdateJob({
    workspaceId: workspace.id,
    channelAccountId: listing.channel_account_id,
    channelListingId: listing.id,
    changes: change,
    quantity: product.on_hand,
    ledgerSeq: Number(product.last_event_seq),
  });
  await logActivity({
    workspaceId: workspace.id,
    skuId: product.sku_id,
    channelAccountId: listing.channel_account_id,
    message: `${label}: follows your Mastore ${FIELD_WORD[f.field]} again.`,
  });
  await requestPushesOrRun([jobId]);
  revalidatePath(back);
  redirect(`${back}?notice=${encodeURIComponent(`${label} now uses your Mastore ${FIELD_WORD[f.field]}.`)}`);
}

const RemoveForm = z.object({ productId: z.string().uuid(), confirm: z.literal("on") });

/** End the item on every channel it is live on, then archive it here. Stock history is kept. */
export async function removeProduct(formData: FormData): Promise<void> {
  const { workspace, userId } = await requireWorkspace();
  const parsed = RemoveForm.safeParse({ productId: formData.get("productId"), confirm: formData.get("confirm") });
  if (!parsed.success)
    redirect(
      `/app/catalogue/${String(formData.get("productId") ?? "")}?error=${encodeURIComponent("Tick the box to confirm removal.")}`,
    );
  const product = await getProductForListing(workspace.id, parsed.data.productId);
  if (!product) redirect("/app/catalogue?error=Not+found");
  const live = await liveListingsForSku(product.sku_id);
  const jobIds: string[] = [];
  for (const l of live) {
    if (l.external_listing_id.startsWith("pending:") || l.status === "ended") continue;
    jobIds.push(
      await enqueueStockJob({
        workspaceId: workspace.id,
        channelAccountId: l.channel_account_id,
        channelListingId: l.id,
        quantity: 0,
        ledgerSeq: Number(product.last_event_seq),
        priority: 0,
        kind: "delist",
        reason: "removed",
      }),
    );
  }
  if (product.on_hand > 0) {
    await applyLedgerEvent({
      workspaceId: workspace.id,
      skuId: product.sku_id,
      kind: "manual_adjust",
      quantityDelta: -product.on_hand,
      idempotencyKey: manualKey({ userId, skuId: product.sku_id, action: "adjust", clientId: `remove-${Date.now()}` }),
      actor: `user:${userId}`,
      metadata: { reason: "product removed" },
    });
  }
  const sql = db();
  await sql`update public.channel_listings set managed = false where sku_id = ${product.sku_id} and status = 'pending'`;
  await sql`update public.products set status = 'archived', deleted_at = now() where id = ${product.id} and workspace_id = ${workspace.id}`;
  await sql`update public.skus set deleted_at = now() where id = ${product.sku_id}`;
  await logActivity({
    workspaceId: workspace.id,
    skuId: product.sku_id,
    message: `${product.title} removed. ${jobIds.length} listing${jobIds.length === 1 ? "" : "s"} being ended.`,
  });
  const r = await requestPushesOrRun(jobIds);
  revalidatePath("/app/catalogue");
  redirect(
    `/app/catalogue?notice=${encodeURIComponent(`${product.title} removed. ${jobIds.length} listing${jobIds.length === 1 ? "" : "s"} ${r.sent > 0 ? "being ended" : "ended"}.`)}`,
  );
}
