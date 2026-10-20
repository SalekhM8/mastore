import type { Page, PushResult, RemoteListing } from "@/domain/channels/types";
import { type AmazonConfig, MFN_CHANNEL, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
import { ListingItem, ListingSearchResults, Restrictions, SubmissionResponse, toMinor } from "./schemas";

/**
 * Listings Items API v2021-08-01. One listing = one seller SKU. Amazon processes every submission
 * asynchronously: `ACCEPTED` means queued, and the live state is read back with getListing.
 */

export type AmazonCondition =
  | "new_new"
  | "new_open_box"
  | "refurbished_refurbished"
  | "used_like_new"
  | "used_very_good"
  | "used_good"
  | "used_acceptable";

/** Our catalogue conditions onto Amazon's. Amazon has no "for parts" grade; acceptable is the floor. */
export const CONDITION_MAP: Record<string, AmazonCondition> = {
  new: "new_new",
  new_other: "new_open_box",
  refurbished: "refurbished_refurbished",
  used_like_new: "used_like_new",
  used_very_good: "used_very_good",
  used_good: "used_good",
  used_acceptable: "used_acceptable",
  for_parts: "used_acceptable",
};

export interface OfferDraft {
  readonly sku: string;
  readonly asin: string;
  readonly productType: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly condition: AmazonCondition;
  readonly conditionNote?: string;
}

export interface OfferChanges {
  readonly priceMinor?: number;
  readonly condition?: AmazonCondition;
  readonly conditionNote?: string;
  readonly title?: string;
  readonly description?: string;
  readonly photoUrls?: readonly string[];
}

const mp = { marketplace_id: UK_MARKETPLACE_ID };

function priceAttr(priceMinor: number) {
  return [{ ...mp, currency: "GBP", our_price: [{ schedule: [{ value_with_tax: priceMinor / 100 }] }] }];
}

function quantityAttr(quantity: number) {
  return [{ fulfillment_channel_code: MFN_CHANNEL, quantity }];
}

function itemPath(sellerId: string, sku: string, query: string): string {
  return `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(sku)}?marketplaceIds=${UK_MARKETPLACE_ID}&issueLocale=en_GB${query}`;
}

/** Maps a 2xx submission response: ACCEPTED is success, INVALID carries Amazon's own reasons. */
function mapSubmission(json: unknown, context: string): PushResult<{ submissionId: string; asin?: string }> {
  const parsed = SubmissionResponse.safeParse(json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.submission.shape",
      messageForSeller: `Amazon returned an unexpected response to the ${context}.`,
    };
  }
  const s = parsed.data;
  if (s.status === "INVALID") {
    const errors = s.issues.filter((i) => i.severity === "ERROR");
    const detail = (errors.length > 0 ? errors : s.issues).map((i) => i.message).join(" ");
    return {
      kind: "terminal",
      code: `amazon.listing.${errors[0]?.code ?? "invalid"}`,
      messageForSeller: detail || `Amazon rejected the ${context}.`,
    };
  }
  const asin = s.identifiers?.find((i) => i.asin)?.asin;
  return { kind: "ok", value: { submissionId: s.submissionId, ...(asin ? { asin } : {}) } };
}

/** Create an offer against an existing catalogue item (ASIN). */
export async function putOffer(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  draft: OfferDraft,
): Promise<PushResult<{ submissionId: string; asin?: string }>> {
  const body = {
    productType: draft.productType,
    requirements: "LISTING_OFFER_ONLY",
    attributes: {
      merchant_suggested_asin: [{ ...mp, value: draft.asin }],
      condition_type: [{ ...mp, value: draft.condition }],
      ...(draft.conditionNote ? { condition_note: [{ ...mp, value: draft.conditionNote.slice(0, 1000) }] } : {}),
      purchasable_offer: priceAttr(draft.priceMinor),
      fulfillment_availability: quantityAttr(draft.quantity),
    },
  };
  // includedData=identifiers is only allowed with mode=VALIDATION_PREVIEW (Amazon, 19 Oct 2026: "Cannot
  // return identifiers outside of validation mode"). The ASIN is the one we matched, so it is not needed back.
  const res = await exchange(cfg, apiUrl(cfg, itemPath(sellerId, draft.sku, "&includedData=issues")), {
    method: "PUT",
    headers: apiHeaders(token),
    body: JSON.stringify(body),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing");
  const mapped = mapSubmission(x.json, "listing");
  return mapped.kind === "ok"
    ? { kind: "ok", value: { ...mapped.value, asin: mapped.value.asin ?? draft.asin } }
    : mapped;
}

async function patch(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
  productType: string,
  patches: readonly { op: "replace" | "merge" | "delete"; path: string; value?: unknown }[],
  context: string,
): Promise<PushResult> {
  const res = await exchange(cfg, apiUrl(cfg, itemPath(sellerId, sku, "&includedData=issues")), {
    method: "PATCH",
    headers: apiHeaders(token),
    body: JSON.stringify({ productType, patches }),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, context);
  const mapped = mapSubmission(x.json, context);
  return mapped.kind === "ok" ? { kind: "ok", value: undefined } : mapped;
}

export function patchQuantity(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
  productType: string,
  quantity: number,
): Promise<PushResult> {
  return patch(
    cfg,
    token,
    sellerId,
    sku,
    productType,
    [{ op: "replace", path: "/attributes/fulfillment_availability", value: quantityAttr(quantity) }],
    "quantity update",
  );
}

export function patchPrice(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
  productType: string,
  priceMinor: number,
): Promise<PushResult> {
  return patch(
    cfg,
    token,
    sellerId,
    sku,
    productType,
    [{ op: "replace", path: "/attributes/purchasable_offer", value: priceAttr(priceMinor) }],
    "price update",
  );
}

/**
 * Edit what a seller can edit on an offer. Title, description and photos belong to the catalogue
 * item and only take effect when Amazon accepts the seller as a contributor; Amazon answers with
 * an issue when it does not, and that message reaches the seller unchanged.
 */
export function patchOffer(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
  productType: string,
  changes: OfferChanges,
): Promise<PushResult> {
  const patches: { op: "replace"; path: string; value: unknown }[] = [];
  if (changes.priceMinor !== undefined)
    patches.push({ op: "replace", path: "/attributes/purchasable_offer", value: priceAttr(changes.priceMinor) });
  if (changes.condition)
    patches.push({ op: "replace", path: "/attributes/condition_type", value: [{ ...mp, value: changes.condition }] });
  if (changes.conditionNote !== undefined)
    patches.push({
      op: "replace",
      path: "/attributes/condition_note",
      value: [{ ...mp, value: changes.conditionNote.slice(0, 1000) }],
    });
  if (changes.title)
    patches.push({
      op: "replace",
      path: "/attributes/item_name",
      value: [{ ...mp, value: changes.title.slice(0, 200) }],
    });
  if (changes.description)
    patches.push({
      op: "replace",
      path: "/attributes/product_description",
      value: [{ ...mp, value: changes.description.slice(0, 2000) }],
    });
  if (changes.photoUrls && changes.photoUrls.length > 0) {
    const [main, ...others] = changes.photoUrls;
    patches.push({
      op: "replace",
      path: "/attributes/main_product_image_locator",
      value: [{ ...mp, media_location: main }],
    });
    others.slice(0, 8).forEach((url, i) => {
      patches.push({
        op: "replace",
        path: `/attributes/other_product_image_locator_${i + 1}`,
        value: [{ ...mp, media_location: url }],
      });
    });
  }
  if (patches.length === 0) return Promise.resolve({ kind: "ok", value: undefined });
  return patch(cfg, token, sellerId, sku, productType, patches, "listing update");
}

export async function deleteListing(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
): Promise<PushResult> {
  const res = await exchange(cfg, apiUrl(cfg, itemPath(sellerId, sku, "")), {
    method: "DELETE",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  // Already gone is the state we wanted.
  if (x.status === 404) return { kind: "ok", value: undefined };
  if (x.status < 200 || x.status >= 300) return classify(x, "listing removal");
  const mapped = mapSubmission(x.json, "listing removal");
  return mapped.kind === "ok" ? { kind: "ok", value: undefined } : mapped;
}

export interface ListingSnapshot {
  readonly sku: string;
  readonly asin?: string;
  readonly productType?: string;
  readonly title: string;
  readonly available: number;
  /**
   * The quantity buyers can buy, as Amazon reports it. Undefined while Amazon is still building a new
   * offer (it reports no quantity at all then): unknown, never 0, so stock is never followed from it.
   */
  readonly liveQuantity?: number;
  /** The quantity Amazon has been told (by Mastore or in Seller Central), before it applies it. */
  readonly submittedQuantity?: number;
  readonly priceMinor: number;
  readonly buyable: boolean;
  readonly photoUrl?: string;
  /** Amazon has attached the offer to a catalogue item (a summary exists). */
  readonly processed: boolean;
  /** What stops buyers seeing the offer, in plain words, most important first. */
  readonly problem?: string;
  /** Where the seller fixes it, when only Amazon can (brand approval). */
  readonly action?: { label: string; url: string };
}

/** Amazon's page where a seller asks to be approved for a gated brand or category. */
export function approvalUrl(asin: string): string {
  return `https://sellercentral.amazon.co.uk/hz/approvalrequest/restrictions/approve?asin=${encodeURIComponent(asin)}`;
}

export const APPROVAL_MESSAGE =
  "Amazon needs to approve your account for this brand before buyers can see it. Request approval on Amazon; once it is granted the listing goes live by itself.";

type IssueT = ReturnType<typeof ListingItem.parse>["issues"][number];

/** Amazon's issue in words a seller acts on. Codes from Seller Central's listing issue list. */
function plainIssue(i: IssueT): string {
  if (i.code === "18299" || i.categories?.includes("QUALIFICATION_REQUIRED")) return APPROVAL_MESSAGE;
  if (i.code === "18555" || i.categories?.includes("INVALID_PRICE"))
    return "Amazon thinks this price is too high for this item and has hidden the offer. Set a lower price for Amazon.";
  return i.message;
}

function toSnapshot(item: ReturnType<typeof ListingItem.parse>): ListingSnapshot {
  const summary = item.summaries.find((s) => s.marketplaceId === UK_MARKETPLACE_ID) ?? item.summaries[0];
  const mfn = item.fulfillmentAvailability.find((f) => f.fulfillmentChannelCode === MFN_CHANNEL);
  const offer =
    item.offers.find((o) => o.marketplaceId === UK_MARKETPLACE_ID && o.offerType !== "B2B") ?? item.offers[0];
  // The price the seller last set. A hidden offer keeps showing its old buyer price in `offers`
  // until Amazon republishes it, so the submitted value is the truth when Amazon returns it.
  const submitted = item.attributes?.purchasable_offer?.find(
    (p) => (!p.marketplace_id || p.marketplace_id === UK_MARKETPLACE_ID) && (!p.audience || p.audience === "ALL"),
  )?.our_price[0]?.schedule[0]?.value_with_tax;
  const setPrice = submitted !== undefined ? Math.round(submitted * 100) : undefined;
  const submittedQuantity = item.attributes?.fulfillment_availability?.find(
    (f) => !f.fulfillment_channel_code || f.fulfillment_channel_code === MFN_CHANNEL,
  )?.quantity;
  return {
    sku: item.sku,
    ...(summary?.asin ? { asin: summary.asin } : {}),
    ...(summary?.productType ? { productType: summary.productType } : {}),
    title: summary?.itemName ?? "",
    // While Amazon builds a new offer it reports no live quantity; the submitted one is what it will have.
    available: mfn?.quantity ?? submittedQuantity ?? 0,
    ...(mfn?.quantity !== undefined ? { liveQuantity: mfn.quantity } : {}),
    ...(submittedQuantity !== undefined ? { submittedQuantity } : {}),
    priceMinor: setPrice ?? (offer ? toMinor(offer.price.amount) : 0),
    buyable: summary?.status.includes("BUYABLE") ?? false,
    ...(summary?.mainImage?.link ? { photoUrl: summary.mainImage.link } : {}),
    processed: summary !== undefined,
    ...problemOf(item.issues, summary?.asin),
  };
}

/** Approval first: until Amazon approves the seller, nothing else on the listing matters. */
function problemOf(issues: readonly IssueT[], asin?: string): Pick<ListingSnapshot, "problem" | "action"> {
  const errors = issues.filter((i) => i.severity === "ERROR");
  if (errors.length === 0) return {};
  const gated = errors.find((i) => plainIssue(i) === APPROVAL_MESSAGE);
  const messages = [...new Set((gated ? [gated, ...errors.filter((e) => e !== gated)] : errors).map(plainIssue))];
  return {
    problem: messages.slice(0, 2).join(" "),
    ...(gated && asin ? { action: { label: "Request approval on Amazon", url: approvalUrl(asin) } } : {}),
  };
}

/**
 * Can this seller list this ASIN in this condition? Amazon gates brands and categories per account;
 * a gated item is accepted by the Listings API and then hidden, so this is asked before publishing.
 */
export async function getRestriction(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  asin: string,
  condition: AmazonCondition,
): Promise<PushResult<{ message: string; action?: { label: string; url: string } } | null>> {
  const q = new URLSearchParams({
    asin,
    sellerId,
    marketplaceIds: UK_MARKETPLACE_ID,
    conditionType: condition,
    reasonLocale: "en_GB",
  });
  const res = await exchange(cfg, apiUrl(cfg, `/listings/2021-08-01/restrictions?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "restriction check");
  const parsed = Restrictions.safeParse(x.json);
  if (!parsed.success) return { kind: "ok", value: null };
  const reason = parsed.data.restrictions.flatMap((r) => r.reasons)[0];
  if (!reason) return { kind: "ok", value: null };
  const link = reason.links?.[0]?.resource;
  if (reason.reasonCode === "APPROVAL_REQUIRED") {
    return {
      kind: "ok",
      value: {
        message: APPROVAL_MESSAGE.replace("before buyers can see it", "before you can sell this item"),
        action: { label: "Request approval on Amazon", url: link ?? approvalUrl(asin) },
      },
    };
  }
  return {
    kind: "ok",
    value: {
      message:
        reason.reasonCode === "NOT_ELIGIBLE"
          ? `Amazon does not let this account sell this item: ${reason.message}`
          : reason.message,
      ...(link ? { action: { label: "See why on Amazon", url: link } } : {}),
    },
  };
}

/** Live state of one listing. A 404 means Amazon no longer has it. */
export async function getListing(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  sku: string,
): Promise<PushResult<ListingSnapshot>> {
  const res = await exchange(
    cfg,
    apiUrl(cfg, itemPath(sellerId, sku, "&includedData=summaries,attributes,offers,fulfillmentAvailability,issues")),
    { method: "GET", headers: apiHeaders(token) },
  );
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing lookup");
  const parsed = ListingItem.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.listing.shape",
      messageForSeller: "Amazon returned an unexpected listing.",
    };
  }
  return { kind: "ok", value: toSnapshot(parsed.data) };
}

const PAGE_SIZE = 20;

export function snapshotToRemote(s: ListingSnapshot): RemoteListing {
  return {
    externalListingId: s.sku,
    externalIds: {
      sku: s.sku,
      ...(s.asin ? { asin: s.asin } : {}),
      ...(s.productType ? { productType: s.productType } : {}),
    },
    title: s.title || s.sku,
    sku: s.sku,
    quantity: s.available,
    price: { amountMinor: s.priceMinor, currency: "GBP" },
    status: "active",
    photoUrls: s.photoUrl ? [s.photoUrl] : [],
  };
}

/** One page of the seller's listings, newest first. Amazon caps paging at 1,000 SKUs per search. */
export async function searchListings(
  cfg: AmazonConfig,
  token: string,
  sellerId: string,
  pageToken?: string,
): Promise<PushResult<Page<RemoteListing>>> {
  const q = new URLSearchParams({
    marketplaceIds: UK_MARKETPLACE_ID,
    includedData: "summaries,offers,fulfillmentAvailability",
    pageSize: String(PAGE_SIZE),
    sortBy: "lastUpdatedDate",
    sortOrder: "DESC",
    ...(pageToken ? { pageToken } : {}),
  });
  const res = await exchange(cfg, apiUrl(cfg, `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing search");
  const parsed = ListingSearchResults.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.search.shape",
      messageForSeller: "Amazon returned an unexpected listing page.",
    };
  }
  const next = parsed.data.pagination?.nextToken;
  return {
    kind: "ok",
    value: {
      items: parsed.data.items.map((i) => snapshotToRemote(toSnapshot(i))),
      ...(next ? { nextCursor: next } : {}),
    },
  };
}
