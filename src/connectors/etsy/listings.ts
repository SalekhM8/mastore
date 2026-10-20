import type { Page, PushResult, RemoteListing } from "@/domain/channels/types";
import type { EtsyConfig } from "./config";
import { apiUrl, classify, exchange, fetcher, form, formHeaders, headers, jsonHeaders, moneyToMinor } from "./http";
import { Inventory, Listing, Listings, ReturnPolicies, ShippingProfiles } from "./schemas";

/**
 * Etsy listings. Quantity, price and SKU live on the listing's inventory (one product, one offering
 * for a listing without variations); title, description, state and images live on the listing.
 * A listing cannot be active without at least one image and a shipping profile.
 */

export type WhoMade = "i_did" | "someone_else" | "collective";
export type WhenMade =
  | "made_to_order"
  | "2020_2026"
  | "2010_2019"
  | "2007_2009"
  | "before_2007"
  | "2000_2006"
  | "1990s"
  | "1980s"
  | "1970s"
  | "1960s"
  | "1950s"
  | "1940s"
  | "1930s"
  | "1920s"
  | "1910s"
  | "1900s"
  | "1800s"
  | "1700s"
  | "before_1700";

export interface ListingDraft {
  readonly sku: string;
  readonly title: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly photoUrls: readonly string[];
  readonly taxonomyId: number;
  readonly whoMade: WhoMade;
  readonly whenMade: WhenMade;
  readonly isSupply: boolean;
  readonly tags?: readonly string[];
  readonly materials?: readonly string[];
  readonly shippingProfileId?: number;
  readonly returnPolicyId?: number;
  /** How soon it is dispatched. Etsy needs a processing profile (readiness state) on every physical listing. */
  readonly processing?: {
    readonly readiness: "ready_to_ship" | "made_to_order";
    readonly min: number;
    readonly max: number;
  };
}

export interface ListingChanges {
  readonly title?: string;
  readonly description?: string;
  readonly priceMinor?: number;
  readonly photoUrls?: readonly string[];
  readonly tags?: readonly string[];
}

export interface Snapshot {
  readonly listingId: string;
  readonly title: string;
  readonly state: (typeof Listing)["_output"]["state"];
  readonly available: number;
  readonly priceMinor: number;
  readonly sku?: string;
  readonly photoUrls: readonly string[];
  readonly url?: string;
}

function toSnapshot(l: (typeof Listing)["_output"]): Snapshot {
  const product = l.inventory?.products.find((p) => !p.is_deleted) ?? l.inventory?.products[0];
  const offering = product?.offerings.find((o) => !o.is_deleted) ?? product?.offerings[0];
  const priceMinor = offering?.price ? moneyToMinor(offering.price) : l.price ? moneyToMinor(l.price) : 0;
  const available = l.state === "active" ? (offering?.quantity ?? l.quantity) : 0;
  return {
    listingId: String(l.listing_id),
    title: l.title,
    state: l.state,
    available,
    priceMinor: Number.isFinite(priceMinor) ? priceMinor : 0,
    ...((product?.sku ?? l.skus?.[0]) ? { sku: (product?.sku ?? l.skus?.[0]) as string } : {}),
    photoUrls: (l.images ?? []).map((i) => i.url_fullxfull ?? i.url_570xN ?? "").filter(Boolean),
    ...(l.url ? { url: l.url } : {}),
  };
}

export function snapshotToRemote(s: Snapshot): RemoteListing {
  return {
    externalListingId: s.listingId,
    externalIds: { listingId: s.listingId, ...(s.sku ? { sku: s.sku } : {}) },
    title: s.title,
    ...(s.sku ? { sku: s.sku } : {}),
    quantity: s.available,
    price: { amountMinor: s.priceMinor, currency: "GBP" },
    status: s.state === "active" || s.state === "sold_out" ? "active" : s.state === "draft" ? "draft" : "ended",
    photoUrls: s.photoUrls,
  };
}

export async function getListing(cfg: EtsyConfig, token: string, listingId: string): Promise<PushResult<Snapshot>> {
  // Etsy no longer accepts an Inventory include on listing reads (20 Oct 2026): the listing's own price,
  // quantity and skus carry what Mastore reads.
  const res = await exchange(cfg, apiUrl(`/listings/${encodeURIComponent(listingId)}?includes=Images`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing lookup");
  const parsed = Listing.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "etsy.listing.shape", messageForSeller: "Etsy returned an unexpected listing." };
  }
  return { kind: "ok", value: toSnapshot(parsed.data) };
}

const PAGE = 100;

/**
 * Up to 100 listings in one request (getListingsByListingIds). Stock is read this way every five
 * minutes, so a shop of any size costs one request per hundred listings, not one per listing.
 * A listing Etsy leaves out of the answer no longer exists.
 */
export async function getListingsBatch(
  cfg: EtsyConfig,
  token: string,
  listingIds: readonly string[],
): Promise<PushResult<ReadonlyMap<string, Snapshot>>> {
  const out = new Map<string, Snapshot>();
  for (let i = 0; i < listingIds.length; i += PAGE) {
    const ids = listingIds.slice(i, i + PAGE);
    // The batch read takes no Inventory include (Etsy, 20 Oct 2026); each listing's own quantity is the stock.
    const q = new URLSearchParams({ listing_ids: ids.join(",") });
    const res = await exchange(cfg, apiUrl(`/listings/batch?${q}`), { method: "GET", headers: headers(cfg, token) });
    if (res.kind !== "ok") return res;
    const x = res.value;
    if (x.status < 200 || x.status >= 300) return classify(x, "listing lookup");
    const parsed = Listings.safeParse(x.json);
    if (!parsed.success) {
      return { kind: "terminal", code: "etsy.listing.shape", messageForSeller: "Etsy returned unexpected listings." };
    }
    for (const l of parsed.data.results) {
      const s = toSnapshot(l);
      out.set(String(s.listingId), s);
    }
  }
  return { kind: "ok", value: out };
}

/** One page of the shop's listings in every state Etsy shows a seller, newest first. */
export async function listShopListings(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  offset: number,
): Promise<PushResult<Page<RemoteListing>>> {
  const q = new URLSearchParams({
    limit: String(PAGE),
    offset: String(offset),
    sort_on: "updated",
    sort_order: "desc",
    includes: "Images",
  });
  const res = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/listings?${q}`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "listing search");
  const parsed = Listings.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "etsy.listings.shape",
      messageForSeller: "Etsy returned an unexpected listing page.",
    };
  }
  const items = parsed.data.results.filter((l) => l.state !== "removed").map((l) => snapshotToRemote(toSnapshot(l)));
  const next = offset + parsed.data.results.length;
  return {
    kind: "ok",
    value: {
      items,
      ...(parsed.data.results.length === PAGE && next < parsed.data.count ? { nextCursor: String(next) } : {}),
    },
  };
}

/** Rewrite the inventory with a new quantity and/or price on every live offering. Keeps SKUs and variations. */
async function updateInventory(
  cfg: EtsyConfig,
  token: string,
  listingId: string,
  change: { quantity?: number; priceMinor?: number; sku?: string },
  context: string,
): Promise<PushResult> {
  const current = await exchange(cfg, apiUrl(`/listings/${encodeURIComponent(listingId)}/inventory`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (current.kind !== "ok") return current;
  if (current.value.status < 200 || current.value.status >= 300) return classify(current.value, context);
  const inv = Inventory.safeParse(current.value.json);
  if (!inv.success) {
    return {
      kind: "terminal",
      code: "etsy.inventory.shape",
      messageForSeller: "Etsy returned an unexpected inventory.",
    };
  }
  const products = inv.data.products
    .filter((p) => !p.is_deleted)
    .map((p) => ({
      sku: change.sku ?? p.sku ?? "",
      property_values: p.property_values,
      offerings: p.offerings
        .filter((o) => !o.is_deleted)
        .map((o) => ({
          price:
            change.priceMinor !== undefined ? change.priceMinor / 100 : o.price ? o.price.amount / o.price.divisor : 0,
          quantity: change.quantity !== undefined ? change.quantity : o.quantity,
          is_enabled: o.is_enabled ?? true,
          ...(o.readiness_state_id ? { readiness_state_id: o.readiness_state_id } : {}),
        })),
    }));
  if (products.length === 0) {
    return {
      kind: "terminal",
      code: "etsy.inventory.empty",
      messageForSeller: "This Etsy listing has no products to update.",
    };
  }
  const body = {
    products,
    price_on_property: inv.data.price_on_property,
    quantity_on_property: inv.data.quantity_on_property,
    sku_on_property: inv.data.sku_on_property,
  };
  const res = await exchange(cfg, apiUrl(`/listings/${encodeURIComponent(listingId)}/inventory`), {
    method: "PUT",
    headers: jsonHeaders(cfg, token),
    body: JSON.stringify(body),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, context);
  return { kind: "ok", value: undefined };
}

export function setQuantity(cfg: EtsyConfig, token: string, listingId: string, quantity: number): Promise<PushResult> {
  return updateInventory(cfg, token, listingId, { quantity }, "quantity update");
}

export function setPrice(cfg: EtsyConfig, token: string, listingId: string, priceMinor: number): Promise<PushResult> {
  return updateInventory(cfg, token, listingId, { priceMinor }, "price update");
}

export async function setState(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  listingId: string,
  state: "active" | "inactive",
): Promise<PushResult> {
  const res = await exchange(
    cfg,
    apiUrl(`/shops/${encodeURIComponent(shopId)}/listings/${encodeURIComponent(listingId)}`),
    { method: "PATCH", headers: formHeaders(cfg, token), body: form({ state }) },
  );
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, `listing ${state}`);
  return { kind: "ok", value: undefined };
}

export async function updateListing(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  listingId: string,
  changes: ListingChanges,
): Promise<PushResult> {
  const fields: Record<string, string | readonly string[] | undefined> = {
    title: changes.title?.slice(0, 140),
    description: changes.description,
    tags: changes.tags?.slice(0, 13),
  };
  if (Object.values(fields).some((v) => v !== undefined)) {
    const res = await exchange(
      cfg,
      apiUrl(`/shops/${encodeURIComponent(shopId)}/listings/${encodeURIComponent(listingId)}`),
      { method: "PATCH", headers: formHeaders(cfg, token), body: form(fields) },
    );
    if (res.kind !== "ok") return res;
    if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "listing update");
  }
  if (changes.priceMinor !== undefined) {
    const priced = await setPrice(cfg, token, listingId, changes.priceMinor);
    if (priced.kind !== "ok") return priced;
  }
  if (changes.photoUrls && changes.photoUrls.length > 0) {
    const imaged = await replaceImages(cfg, token, shopId, listingId, changes.photoUrls);
    if (imaged.kind !== "ok") return imaged;
  }
  return { kind: "ok", value: undefined };
}

/** Upload photos by URL. Etsy wants the bytes, so each is fetched then posted as multipart. */
export async function replaceImages(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  listingId: string,
  urls: readonly string[],
): Promise<PushResult> {
  const f = fetcher(cfg);
  for (const [i, url] of urls.slice(0, 10).entries()) {
    let bytes: Blob;
    try {
      const img = await f(url);
      if (!img.ok) {
        return {
          kind: "terminal",
          code: "etsy.image.fetch",
          messageForSeller: `The photo at ${url} could not be downloaded.`,
        };
      }
      bytes = await img.blob();
    } catch {
      return { kind: "retryable", message: `Photo download failed for ${url}` };
    }
    const fd = new FormData();
    fd.set("image", bytes, `photo-${i + 1}.jpg`);
    fd.set("rank", String(i + 1));
    fd.set("overwrite", "true");
    const res = await exchange(
      cfg,
      apiUrl(`/shops/${encodeURIComponent(shopId)}/listings/${encodeURIComponent(listingId)}/images`),
      { method: "POST", headers: headers(cfg, token), body: fd },
    );
    if (res.kind !== "ok") return res;
    if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "photo upload");
  }
  return { kind: "ok", value: undefined };
}

/** How many processing profiles the shop has. */
export async function processingProfileCount(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
): Promise<PushResult<number>> {
  const res = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/readiness-state-definitions`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "processing profile lookup");
  return { kind: "ok", value: ((res.value.json as { results?: unknown[] }).results ?? []).length };
}

/**
 * The shop's processing profile for this dispatch time: the one that matches, or a new one. A new
 * Etsy shop has none, and Etsy refuses a physical listing without one ("readiness_state_id is required").
 */
export async function ensureProcessingProfile(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  p: { readiness: "ready_to_ship" | "made_to_order"; min: number; max: number },
): Promise<PushResult<number>> {
  const path = apiUrl(`/shops/${encodeURIComponent(shopId)}/readiness-state-definitions`);
  const list = await exchange(cfg, path, { method: "GET", headers: headers(cfg, token) });
  if (list.kind !== "ok") return list;
  if (list.value.status < 200 || list.value.status >= 300) return classify(list.value, "processing profile lookup");
  // Etsy reads these back as min_processing_days / max_processing_days (a real shop, 20 Oct 2026).
  const found = (
    (
      list.value.json as {
        results?: {
          readiness_state_id: number;
          readiness_state?: string;
          min_processing_days?: number;
          max_processing_days?: number;
        }[];
      }
    ).results ?? []
  ).find(
    (d) => d.readiness_state === p.readiness && d.min_processing_days === p.min && d.max_processing_days === p.max,
  );
  if (found) return { kind: "ok", value: found.readiness_state_id };
  const made = await exchange(cfg, path, {
    method: "POST",
    headers: formHeaders(cfg, token),
    body: form({
      readiness_state: p.readiness,
      min_processing_time: p.min,
      max_processing_time: p.max,
      processing_time_unit: "days",
    }),
  });
  if (made.kind !== "ok") return made;
  // Shops connected before Mastore asked for shops_w cannot have one made for them: say what to do.
  if (made.value.status === 403) {
    const days =
      p.readiness === "made_to_order"
        ? `made to order, ${p.min} to ${p.max} days`
        : `ready to dispatch in ${p.min} to ${p.max} days`;
    return {
      kind: "terminal",
      code: "etsy.processing.no_permission",
      messageForSeller: `Etsy needs a processing profile on this listing. On Etsy, go to Settings, Delivery settings, Your processing profiles, Create new, and choose ${days}. Then publish again here; Mastore will use it.`,
    };
  }
  if (made.value.status < 200 || made.value.status >= 300) return classify(made.value, "processing profile");
  const id = (made.value.json as { readiness_state_id?: number }).readiness_state_id;
  return typeof id === "number"
    ? { kind: "ok", value: id }
    : { kind: "terminal", code: "etsy.processing.shape", messageForSeller: "Etsy returned no processing profile." };
}

export async function firstShippingProfile(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
): Promise<PushResult<number | null>> {
  const res = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/shipping-profiles`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "shipping profile lookup");
  const parsed = ShippingProfiles.safeParse(res.value.json);
  if (!parsed.success) return { kind: "ok", value: null };
  return { kind: "ok", value: parsed.data.results.find((p) => !p.is_deleted)?.shipping_profile_id ?? null };
}

export async function firstReturnPolicy(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
): Promise<PushResult<number | null>> {
  const res = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/policies/return`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "return policy lookup");
  const parsed = ReturnPolicies.safeParse(res.value.json);
  if (!parsed.success) return { kind: "ok", value: null };
  return { kind: "ok", value: parsed.data.results[0]?.return_policy_id ?? null };
}

/**
 * Create and activate a listing: draft with the shop's shipping profile and return policy, SKU on
 * the inventory, photos, then state active. Returns the listing id.
 */
export async function createListing(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  draft: ListingDraft,
): Promise<PushResult<{ listingId: string }>> {
  let shippingProfileId = draft.shippingProfileId ?? null;
  if (shippingProfileId === null) {
    const sp = await firstShippingProfile(cfg, token, shopId);
    if (sp.kind !== "ok") return sp;
    shippingProfileId = sp.value;
  }
  if (shippingProfileId === null) {
    return {
      kind: "terminal",
      code: "etsy.no_shipping_profile",
      messageForSeller:
        "This Etsy shop has no delivery profile yet. Create one in Etsy's Shop Manager, then publish again.",
    };
  }
  let returnPolicyId = draft.returnPolicyId ?? null;
  if (returnPolicyId === null) {
    const rp = await firstReturnPolicy(cfg, token, shopId);
    if (rp.kind !== "ok") return rp;
    returnPolicyId = rp.value;
  }

  const readiness = await ensureProcessingProfile(
    cfg,
    token,
    shopId,
    draft.processing ?? { readiness: "ready_to_ship", min: 1, max: 3 },
  );
  if (readiness.kind !== "ok") return readiness;

  const created = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/listings`), {
    method: "POST",
    headers: formHeaders(cfg, token),
    body: form({
      quantity: Math.max(1, draft.quantity),
      title: draft.title.slice(0, 140),
      description: draft.description,
      price: draft.priceMinor / 100,
      who_made: draft.whoMade,
      when_made: draft.whenMade,
      taxonomy_id: draft.taxonomyId,
      shipping_profile_id: shippingProfileId,
      readiness_state_id: readiness.value,
      return_policy_id: returnPolicyId ?? undefined,
      is_supply: draft.isSupply,
      type: "physical",
      tags: draft.tags?.slice(0, 13),
      materials: draft.materials?.slice(0, 13),
    }),
  });
  if (created.kind !== "ok") return created;
  if (created.value.status < 200 || created.value.status >= 300) return classify(created.value, "listing");
  const parsed = Listing.safeParse(created.value.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "etsy.listing.shape", messageForSeller: "Etsy returned an unexpected listing." };
  }
  const listingId = String(parsed.data.listing_id);
  // Until it is activated the listing is a draft only Mastore made. A step that fails takes it away
  // again, so trying again never leaves a second draft behind in the seller's shop.
  const failed = async (r: Exclude<PushResult, { kind: "ok" }>) => {
    await exchange(cfg, apiUrl(`/listings/${encodeURIComponent(listingId)}`), {
      method: "DELETE",
      headers: headers(cfg, token),
    });
    return r;
  };

  const withSku = await updateInventory(cfg, token, listingId, { sku: draft.sku, quantity: draft.quantity }, "listing");
  if (withSku.kind !== "ok") return failed(withSku);
  if (draft.photoUrls.length > 0) {
    const imaged = await replaceImages(cfg, token, shopId, listingId, draft.photoUrls);
    if (imaged.kind !== "ok") return failed(imaged);
  }
  if (draft.quantity > 0) {
    const live = await setState(cfg, token, shopId, listingId, "active");
    if (live.kind !== "ok") return failed(live);
  }
  return { kind: "ok", value: { listingId } };
}

/** Deleting is permanent on Etsy; deactivating keeps the listing, its photos and its stats. */
export async function deactivate(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  listingId: string,
): Promise<PushResult> {
  const r = await setState(cfg, token, shopId, listingId, "inactive");
  // Already gone or already inactive is the state we wanted.
  if (r.kind === "terminal" && (r.code === "etsy.not_found" || /inactive|already/i.test(r.messageForSeller))) {
    return { kind: "ok", value: undefined };
  }
  return r;
}
