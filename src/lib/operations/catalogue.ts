import { randomBytes } from "node:crypto";
import { createPendingListing, createProductWithSku, getProductForListing } from "@/db/catalogue";
import { getChannelAccount } from "@/db/channel-accounts";
import { db, json } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import { addOwnFields, getListing, liveListingsForSku, mastoreValuesForListing, removeOwnField } from "@/db/listings";
import { logActivity } from "@/db/ops";
import { enqueueListingCreateJob, enqueueListingUpdateJob, enqueueStockJob } from "@/db/push-jobs";
import { decideReturnRequest, getReturnRequest } from "@/db/returns";
import { manualKey } from "@/domain/ledger/idempotency";
import { fieldsTouched, type OwnField, withoutOwn } from "@/domain/listings/own-fields";
import { priceFor, ruleFrom } from "@/domain/pricing/rules";
import { CHANNEL_LABEL } from "@/jobs/connectors";
import { draftFor, planProduct, saveChoice } from "@/jobs/listing-plan";
import { requestPushesOrRun } from "@/jobs/push";

/**
 * What a seller can do to their catalogue, as plain functions. The app's forms and the Claude and
 * ChatGPT connector both call these, so a change made from a chat behaves exactly like the same
 * change made on screen. Every function is scoped to one workspace and acts as one user.
 */

export interface Actor {
  readonly workspaceId: string;
  readonly userId: string;
}

/** A problem the seller can fix, in words they can act on. */
export class OperationError extends Error {}

export const CONDITIONS = [
  "new",
  "new_other",
  "refurbished",
  "used_like_new",
  "used_very_good",
  "used_good",
  "used_acceptable",
  "for_parts",
] as const;
export type Condition = (typeof CONDITIONS)[number];

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

export interface NewProduct {
  title: string;
  description: string;
  priceMinor: number;
  quantity: number;
  condition: Condition;
  brand?: string;
  colour?: string;
  size?: string;
  material?: string;
  costMinor?: number | null;
  sku?: string;
  barcode?: string;
  photoUrls?: readonly string[];
  /** Channel-specific answers kept on the product (asin, etsy_*, tiktok_category_id, depop_*). */
  attributes?: Readonly<Record<string, string>>;
}

export async function createProduct(actor: Actor, p: NewProduct): Promise<{ productId: string; sku: string }> {
  const sku = p.sku?.trim() ? p.sku.trim() : `MAS-${randomBytes(3).toString("hex").toUpperCase()}`;
  const { productId, skuId } = await createProductWithSku({
    workspaceId: actor.workspaceId,
    title: p.title,
    itemType: p.quantity <= 1 ? "unique" : "stocked",
    priceMinor: p.priceMinor,
    sku,
    condition: p.condition,
    attributes: {
      ...(p.colour ? { colour: p.colour } : {}),
      ...(p.size ? { size: p.size } : {}),
      ...(p.material ? { material: p.material } : {}),
      ...(p.attributes ?? {}),
    },
  });
  const sql = db();
  await sql`update public.products set description = ${p.description}, brand = ${p.brand ?? null},
            cost_minor = ${p.costMinor ?? null} where id = ${productId}`;
  if (p.barcode) await sql`update public.skus set barcode = ${p.barcode} where id = ${skuId}`;
  for (const [i, url] of (p.photoUrls ?? []).entries()) {
    await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path) values (${actor.workspaceId}, ${productId}, ${i}, ${url})`;
  }
  await applyLedgerEvent({
    workspaceId: actor.workspaceId,
    skuId,
    kind: "restock",
    quantityDelta: p.quantity,
    idempotencyKey: manualKey({ userId: actor.userId, skuId, action: "restock", clientId: "initial" }),
    actor: `user:${actor.userId}`,
    metadata: { reason: "created in Mastore" },
  });
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId,
    message: `Added ${p.title} with ${p.quantity} in stock.`,
  });
  return { productId, sku };
}

async function productOrThrow(actor: Actor, productId: string) {
  const product = await getProductForListing(actor.workspaceId, productId);
  if (!product) throw new OperationError("That product was not found.");
  return product;
}

/** Set stock to an exact number. The ledger records the difference and every live listing follows. */
export async function setStock(
  actor: Actor,
  productId: string,
  quantity: number,
): Promise<{ title: string; onHand: number; updates: number; unchanged: boolean }> {
  const product = await productOrThrow(actor, productId);
  const delta = quantity - product.on_hand;
  if (delta === 0) return { title: product.title, onHand: product.on_hand, updates: 0, unchanged: true };
  const result = await applyLedgerEvent({
    workspaceId: actor.workspaceId,
    skuId: product.sku_id,
    kind: delta > 0 ? "restock" : "manual_adjust",
    quantityDelta: delta,
    idempotencyKey: manualKey({
      userId: actor.userId,
      skuId: product.sku_id,
      action: delta > 0 ? "restock" : "adjust",
      clientId: `${Date.now()}`,
    }),
    actor: `user:${actor.userId}`,
    metadata: { set_to: quantity },
  });
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: product.sku_id,
    message: `${product.title}: stock set to ${result.on_hand}. ${plural(result.job_ids.length, "channel update")} queued.`,
  });
  await requestPushesOrRun(result.job_ids);
  return { title: product.title, onHand: result.on_hand, updates: result.job_ids.length, unchanged: false };
}

export interface ProductPatch {
  title?: string;
  /** Empty string leaves each marketplace's own description alone. */
  description?: string;
  priceMinor?: number;
  condition?: Condition;
  brand?: string;
  colour?: string;
  size?: string;
  material?: string;
  costMinor?: number | null;
  barcode?: string;
  /** Replaces the photos when given. */
  photoUrls?: readonly string[];
}

/**
 * Edit the product. Only fields that actually changed go to the marketplaces, and only to the listings
 * in `sendTo` (listing ids; null means every live listing). A listing left out keeps its own title,
 * price or description from then on.
 */
export async function updateProduct(
  actor: Actor,
  productId: string,
  patch: ProductPatch,
  sendTo: ReadonlySet<string> | null = null,
): Promise<{ title: string; updated: number; kept: number; changed: boolean }> {
  const product = await productOrThrow(actor, productId);
  const next = {
    title: patch.title ?? product.title,
    description: patch.description ?? product.description,
    priceMinor: patch.priceMinor ?? Number(product.base_price_minor),
    condition: patch.condition ?? product.condition,
    brand: patch.brand ?? product.brand ?? "",
  };
  const sql = db();
  await sql`update public.products set title = ${next.title}, description = ${next.description}, base_price_minor = ${next.priceMinor},
            condition = ${next.condition}, brand = ${next.brand || null}
            where id = ${productId} and workspace_id = ${actor.workspaceId}`;
  if (patch.costMinor !== undefined)
    await sql`update public.products set cost_minor = ${patch.costMinor} where id = ${productId} and workspace_id = ${actor.workspaceId}`;
  const attrs: Record<string, string | null> = {};
  if (patch.colour !== undefined) attrs.colour = patch.colour || null;
  if (patch.size !== undefined) attrs.size = patch.size || null;
  if (patch.material !== undefined) attrs.material = patch.material || null;
  if (Object.keys(attrs).length)
    await sql`update public.products set attributes = attributes || ${json(sql, attrs)} where id = ${productId}`;
  if (patch.barcode !== undefined)
    await sql`update public.skus set barcode = ${patch.barcode || null} where id = ${product.sku_id}`;
  if (patch.photoUrls !== undefined) {
    await sql`delete from public.product_photos where product_id = ${productId}`;
    for (const [i, url] of patch.photoUrls.entries()) {
      await sql`insert into public.product_photos (workspace_id, product_id, position, storage_path) values (${actor.workspaceId}, ${productId}, ${i}, ${url})`;
    }
  }
  // Only what the seller actually changed goes to the marketplaces. Sending unchanged fields would
  // overwrite content the seller wrote on the channel itself, such as an eBay description Mastore never imported.
  const photos = patch.photoUrls ?? [];
  const changes: Record<string, unknown> = {
    ...(next.title !== product.title ? { title: next.title } : {}),
    ...(next.description && next.description !== product.description ? { description: next.description } : {}),
    ...(next.priceMinor !== Number(product.base_price_minor) ? { priceMinor: next.priceMinor } : {}),
    ...(next.condition !== product.condition ? { condition: next.condition } : {}),
    ...(next.brand && next.brand !== (product.brand ?? "") ? { brand: next.brand } : {}),
    ...(photos.length && photos.join("\n") !== product.photo_urls.join("\n") ? { photoUrls: photos } : {}),
  };
  if (Object.keys(changes).length === 0) return { title: next.title, updated: 0, kept: 0, changed: false };
  const live = await liveListingsForSku(product.sku_id);
  // Each shop's price rule applies to a price change, so "Amazon +15%" stays true after edits.
  const settings = new Map(
    (
      await sql<{ id: string; account_settings: Record<string, unknown> }[]>`
        select id, account_settings from public.channel_accounts where workspace_id = ${actor.workspaceId}`
    ).map((r) => [r.id, r.account_settings]),
  );
  const jobIds: string[] = [];
  let kept = 0;
  for (const l of live) {
    if (l.external_listing_id.startsWith("pending:")) continue;
    if (sendTo && !sendTo.has(l.id)) {
      await addOwnFields(l.id, fieldsTouched(changes));
      kept++;
      continue;
    }
    const forShop = withoutOwn(changes, l.own_fields ?? []);
    if (Object.keys(forShop).length === 0) {
      kept++;
      continue;
    }
    const rule = ruleFrom(settings.get(l.channel_account_id)?.defaults as Record<string, unknown> | undefined);
    const perShop =
      forShop.priceMinor !== undefined ? { ...forShop, priceMinor: priceFor(next.priceMinor, rule) } : forShop;
    jobIds.push(
      await enqueueListingUpdateJob({
        workspaceId: actor.workspaceId,
        channelAccountId: l.channel_account_id,
        channelListingId: l.id,
        changes: perShop,
        quantity: product.on_hand,
        ledgerSeq: Number(product.last_event_seq),
      }),
    );
  }
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: product.sku_id,
    message: `${next.title}: details updated. ${plural(jobIds.length, "listing")} being updated.`,
  });
  await requestPushesOrRun(jobIds);
  return { title: next.title, updated: jobIds.length, kept, changed: true };
}

export interface ChannelAnswers {
  category?: { id: string; name: string };
  values: Record<string, string>;
}

/**
 * Publish to the given connected accounts. Saves any category picks and answers first. Accounts that
 * are not ready are reported with what is missing, never half-published.
 */
export async function publish(
  actor: Actor,
  productId: string,
  accountIds: ReadonlySet<string>,
  answers: ReadonlyMap<string, ChannelAnswers> = new Map(),
): Promise<{ sent: string[]; blocked: string[]; alreadyLive: string[] }> {
  await productOrThrow(actor, productId);
  for (const [accountId, a] of answers) {
    await saveChoice(actor.workspaceId, productId, accountId, {
      ...(a.category ? { category_id: a.category.id, category_name: a.category.name } : {}),
      values: a.values,
    });
  }
  const planned = await planProduct(actor.workspaceId, productId);
  if (!planned) throw new OperationError("That product was not found.");
  const { product, plans } = planned;
  const sent: string[] = [];
  const blocked: string[] = [];
  const alreadyLive: string[] = [];
  const jobIds: string[] = [];
  for (const plan of plans) {
    if (!accountIds.has(plan.accountId)) continue;
    if (plan.listing && (plan.listing.status === "active" || plan.listing.status === "pending")) {
      alreadyLive.push(plan.label);
      continue;
    }
    if (!plan.ready) {
      const why = [
        ...(plan.blocker ? [plan.blocker.message] : []),
        ...plan.problems,
        ...plan.missing.map((m) => `${m.label ?? m.name} is needed`),
      ];
      blocked.push(`${plan.label}: ${why.join(", ") || plan.unavailable || "not ready"}`);
      continue;
    }
    const draft = draftFor(product, plan);
    const listingId = await createPendingListing({
      workspaceId: actor.workspaceId,
      channelAccountId: plan.accountId,
      skuId: product.sku_id,
      priceMinor: draft.priceMinor,
      quantity: draft.quantity,
      titleSnapshot: product.title,
    });
    jobIds.push(
      await enqueueListingCreateJob({
        workspaceId: actor.workspaceId,
        channelAccountId: plan.accountId,
        channelListingId: listingId,
        draft,
        quantity: draft.quantity,
        ledgerSeq: Number(product.last_event_seq),
      }),
    );
    sent.push(plan.label);
  }
  if (jobIds.length) {
    await logActivity({
      workspaceId: actor.workspaceId,
      actorUserId: actor.userId,
      skuId: product.sku_id,
      message: `${product.title}: publishing to ${sent.join(", ")}.`,
    });
    await requestPushesOrRun(jobIds);
  }
  return { sent, blocked, alreadyLive };
}

/** End the item on every channel it is live on, then archive it. Stock history is kept. */
export async function removeProduct(actor: Actor, productId: string): Promise<{ title: string; ending: number }> {
  const product = await productOrThrow(actor, productId);
  const live = await liveListingsForSku(product.sku_id);
  // Stock to 0 first, then the delists. The other order lets the stock change cancel the queued delist
  // (a newer job of another kind replaces it), and the listing is left live at 0 instead of ended.
  let seq = Number(product.last_event_seq);
  if (product.on_hand > 0) {
    const zeroed = await applyLedgerEvent({
      workspaceId: actor.workspaceId,
      skuId: product.sku_id,
      kind: "manual_adjust",
      quantityDelta: -product.on_hand,
      idempotencyKey: manualKey({
        userId: actor.userId,
        skuId: product.sku_id,
        action: "adjust",
        clientId: `remove-${Date.now()}`,
      }),
      actor: `user:${actor.userId}`,
      metadata: { reason: "product removed" },
    });
    seq = Number(zeroed.event_seq);
  }
  const ending = live.filter((l) => !l.external_listing_id.startsWith("pending:") && l.status !== "ended");
  if (ending.length) {
    // Ending a listing makes its stock change moot.
    await db()`
      update public.push_jobs set status = 'superseded', finished_at = now()
      where channel_listing_id = any(${ending.map((l) => l.id)}::uuid[]) and kind = 'stock' and status = 'queued'`;
  }
  const jobIds: string[] = [];
  for (const l of ending) {
    jobIds.push(
      await enqueueStockJob({
        workspaceId: actor.workspaceId,
        channelAccountId: l.channel_account_id,
        channelListingId: l.id,
        quantity: 0,
        ledgerSeq: seq,
        priority: 0,
        kind: "delist",
        reason: "removed",
      }),
    );
  }
  const sql = db();
  await sql`update public.channel_listings set managed = false where sku_id = ${product.sku_id} and status = 'pending'`;
  await sql`update public.products set status = 'archived', deleted_at = now() where id = ${product.id} and workspace_id = ${actor.workspaceId}`;
  await sql`update public.skus set deleted_at = now() where id = ${product.sku_id}`;
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: product.sku_id,
    message: `${product.title} removed. ${plural(jobIds.length, "listing")} being ended.`,
  });
  await requestPushesOrRun(jobIds);
  return { title: product.title, ending: jobIds.length };
}

/** One listing follows the product again for one field, and gets Mastore's value now. */
export async function followMastore(
  actor: Actor,
  productId: string,
  listingId: string,
  field: OwnField,
): Promise<{ label: string }> {
  const product = await productOrThrow(actor, productId);
  const listing = await getListing(listingId);
  const values = await mastoreValuesForListing(listingId);
  if (!listing || !values || listing.workspace_id !== actor.workspaceId || listing.sku_id !== product.sku_id) {
    throw new OperationError("That listing was not found.");
  }
  const account = await getChannelAccount(listing.channel_account_id);
  const label = account ? CHANNEL_LABEL[account.channel] : "This marketplace";
  await removeOwnField(listing.id, field);
  const change =
    field === "title"
      ? { title: values.title }
      : field === "price"
        ? { priceMinor: priceFor(values.basePriceMinor, ruleFrom(values.accountDefaults)) }
        : { description: values.description };
  const jobId = await enqueueListingUpdateJob({
    workspaceId: actor.workspaceId,
    channelAccountId: listing.channel_account_id,
    channelListingId: listing.id,
    changes: change,
    quantity: product.on_hand,
    ledgerSeq: Number(product.last_event_seq),
  });
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: product.sku_id,
    channelAccountId: listing.channel_account_id,
    message: `${label}: follows your Mastore ${field} again.`,
  });
  await requestPushesOrRun([jobId]);
  return { label };
}

/**
 * Gives one listing its own price and/or title, set from Mastore: only that marketplace changes, the
 * product and every other listing stay as they are. "Use Mastore's" undoes it.
 */
export async function setListingOwn(
  actor: Actor,
  productId: string,
  listingId: string,
  values: { priceMinor?: number; title?: string },
): Promise<{ label: string; fields: OwnField[] }> {
  const product = await productOrThrow(actor, productId);
  const listing = await getListing(listingId);
  if (!listing || listing.workspace_id !== actor.workspaceId || listing.sku_id !== product.sku_id || !listing.managed) {
    throw new OperationError("That listing was not found.");
  }
  if (listing.external_listing_id.startsWith("pending:") || listing.status !== "active") {
    throw new OperationError("That listing is not live yet. Try again once it is.");
  }
  const changes: Record<string, unknown> = {};
  const fields: OwnField[] = [];
  if (values.priceMinor !== undefined) {
    if (!(values.priceMinor > 0)) throw new OperationError("Enter a price above £0.");
    changes.priceMinor = values.priceMinor;
    fields.push("price");
  }
  if (values.title !== undefined) {
    const t = values.title.trim();
    if (t.length < 1 || t.length > 80) throw new OperationError("A title needs 1 to 80 characters.");
    changes.title = t;
    fields.push("title");
  }
  if (fields.length === 0) throw new OperationError("Nothing to change.");
  const account = await getChannelAccount(listing.channel_account_id);
  const label = account ? CHANNEL_LABEL[account.channel] : "This marketplace";
  await addOwnFields(listing.id, fields);
  const jobId = await enqueueListingUpdateJob({
    workspaceId: actor.workspaceId,
    channelAccountId: listing.channel_account_id,
    channelListingId: listing.id,
    changes,
    quantity: product.on_hand,
    ledgerSeq: Number(product.last_event_seq),
    explicit: fields,
  });
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: product.sku_id,
    channelAccountId: listing.channel_account_id,
    message: `${product.title}: ${fields.join(" and ")} on ${label} set to ${[
      values.priceMinor !== undefined ? `£${(values.priceMinor / 100).toFixed(2)}` : null,
      values.title !== undefined ? `"${values.title.trim()}"` : null,
    ]
      .filter(Boolean)
      .join(" and ")}. Your other marketplaces are unchanged.`,
  });
  await requestPushesOrRun([jobId]);
  return { label, fields };
}

/** The seller's decision on a return. Restocking is a ledger event, so every channel gets the new quantity. */
export async function decideReturn(
  actor: Actor,
  returnId: string,
  restock: boolean,
): Promise<{ orderId: string; restocked: boolean; alreadyDecided: boolean }> {
  const r = await getReturnRequest(returnId);
  if (!r || r.workspace_id !== actor.workspaceId) throw new OperationError("That return was not found.");
  if (r.status !== "pending") return { orderId: r.external_order_id, restocked: false, alreadyDecided: true };
  let seq: number | undefined;
  if (restock && r.sku_id) {
    const result = await applyLedgerEvent({
      workspaceId: actor.workspaceId,
      skuId: r.sku_id,
      kind: "return",
      quantityDelta: r.quantity,
      idempotencyKey: `return-decision:${r.id}`,
      actor: `user:${actor.userId}`,
      // No source account: the channel the item came back from needs the new quantity too.
      metadata: { return_request_id: r.id, external_order_id: r.external_order_id },
    });
    seq = Number(result.event_seq);
    await requestPushesOrRun(result.job_ids);
  }
  await decideReturnRequest({
    id: r.id,
    status: restock ? "restocked" : "not_restocked",
    userId: actor.userId,
    ...(seq ? { ledgerEventSeq: seq } : {}),
  });
  await logActivity({
    workspaceId: actor.workspaceId,
    actorUserId: actor.userId,
    skuId: r.sku_id,
    message: restock
      ? `Return on order ${r.external_order_id}: ${r.quantity} put back on sale on every channel.`
      : `Return on order ${r.external_order_id}: not put back on sale.`,
  });
  return { orderId: r.external_order_id, restocked: restock, alreadyDecided: false };
}
