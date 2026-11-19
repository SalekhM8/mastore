import type { CategoryOption, SellerAction } from "@/connectors/contract";
import { getProductForListing, type ProductForListing } from "@/db/catalogue";
import { db, json } from "@/db/client";
import {
  isIsbn,
  type Requirement,
  resolveAll,
  type SharedDetails,
  sharedFromAnswers,
  type ValueSource,
} from "@/domain/catalogue/requirements";
import type { Channel, ListingDraft } from "@/domain/channels/types";
import { describeRule, priceFor, ruleFrom } from "@/domain/pricing/rules";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";

/**
 * "Describe once, sell everywhere." For one product and every connected shop: the category
 * (suggested, or the seller's choice), each required detail filled from the shared product fields,
 * what is still missing, and whether it is ready to publish. Suggestions are stored on the product
 * so opening the page again does not call the marketplaces again.
 */

/** Saved per product, per channel account, under products.attributes.channels[accountId]. */
const SUGGEST_VERSION = "v5";

export interface ChannelChoice {
  category_id?: string;
  category_name?: string;
  suggestions?: CategoryOption[];
  /** The title the suggestions were made for; a new title gets new suggestions. */
  suggested_for?: string;
  values?: Record<string, string>;
}

export interface ChannelPlan {
  readonly accountId: string;
  readonly channel: Channel;
  readonly label: string;
  readonly accountName: string;
  /** "Category", or "Amazon product" where the choice is a catalogue item. */
  readonly categoryLabel: string;
  readonly category: CategoryOption | null;
  readonly suggestions: readonly CategoryOption[];
  readonly canSearch: boolean;
  readonly requirements: readonly Requirement[];
  readonly values: Readonly<Record<string, string>>;
  /** Where each filled value came from, so the seller can tell a guess from their own answer. */
  readonly sources: Readonly<Record<string, ValueSource>>;
  readonly missing: readonly Requirement[];
  /** Things the seller must fix on the product itself (photo, price), in plain words. */
  readonly problems: readonly string[];
  /** Something only the marketplace can clear (Amazon brand approval), with where to clear it. */
  readonly blocker?: { message: string; action?: SellerAction; badge?: string };
  readonly listing: {
    status: string;
    externalId: string;
    /** False for a listing found on the marketplace that Mastore does not keep in sync yet. */
    managed: boolean;
    error?: string;
    ownPriceMinor?: number;
    /** The marketplace is still processing the new listing, or reported a problem with it. */
    review?: { state: "processing" | "problem"; message?: string; badge?: string; action?: SellerAction };
  } | null;
  readonly ready: boolean;
  /** This channel cannot be planned yet (connector or account problem). */
  readonly unavailable?: string;
  /** The price this shop will show, after its price rule. */
  readonly priceMinor: number;
  readonly priceRule: string;
}

const PHOTO_REQUIRED = new Set<Channel>(["ebay", "etsy", "tiktok", "depop"]);
const SUPPORTS_PLANNING = new Set<Channel>([
  "ebay",
  "etsy",
  "amazon",
  "tiktok",
  "storefront",
  "shopify",
  "woocommerce",
]);
/** A seller's own website needs no marketplace category: the product goes straight into their shop. */
const NO_CATEGORY = new Set<Channel>(["storefront", "shopify", "woocommerce"]);

/** Whether publishing to this channel asks for a category (or Amazon product) first. */
export function needsCategory(channel: Channel): boolean {
  return !NO_CATEGORY.has(channel);
}

export function sharedDetails(p: ProductForListing): SharedDetails {
  const a = p.attributes as Record<string, unknown>;
  const s = (k: string) => (typeof a[k] === "string" && (a[k] as string).trim() ? (a[k] as string).trim() : undefined);
  return {
    title: p.title,
    ...(p.description ? { description: p.description } : {}),
    ...(p.brand ? { brand: p.brand } : {}),
    ...(s("colour") ? { colour: s("colour") as string } : {}),
    ...(s("size") ? { size: s("size") as string } : {}),
    ...(s("material") ? { material: s("material") as string } : {}),
    ...(p.barcode ? { barcode: p.barcode } : {}),
    ...(p.condition ? { condition: p.condition } : {}),
    ...(book(p).author ? { author: book(p).author as string } : {}),
    ...(book(p).language ? { language: book(p).language as string } : {}),
  };
}

/** The book record behind the product's ISBN, once looked up (products.attributes.book). */
function book(p: ProductForListing): { author?: string; language?: string; title?: string } {
  const b = (p.attributes as Record<string, unknown>).book;
  return b && typeof b === "object" ? (b as { author?: string; language?: string }) : {};
}

/**
 * A book's author and language come from its ISBN, looked up once through a connected shop that
 * can (Amazon's catalogue) and kept on the product, so no marketplace asks the seller for them.
 */
async function learnBook(p: ProductForListing, accounts: readonly AccountRow[]): Promise<ProductForListing> {
  const a = p.attributes as Record<string, unknown>;
  if (!isIsbn(p.barcode ?? undefined) || a.book) return p;
  const book = await lookupIsbn(accounts, p.barcode as string);
  if (book === undefined) return p;
  // Remembered even when not found, so the lookup is not repeated on every page view.
  const found = { ...(book ?? {}), looked_up_at: new Date().toISOString() };
  const sql = db();
  await sql`update public.products set attributes = attributes || ${json(sql, { book: found })} where id = ${p.id}`;
  return { ...p, attributes: { ...a, book: found } };
}

type Book = { title?: string; author?: string; language?: string };

/** The book behind an ISBN through the first shop that can look one up; null when none found it, undefined when none could ask. */
async function lookupIsbn(accounts: readonly AccountRow[], isbn: string): Promise<Book | null | undefined> {
  for (const acct of accounts) {
    const connector = getConnector(acct.channel);
    if (!connector?.lookupBook) continue;
    const loaded = await loadFreshAccount(acct.channel, acct.id);
    if (!loaded.ok) continue;
    const r = await connector.lookupBook(loaded.context, isbn);
    if (r.kind !== "ok") continue;
    return r.value ?? null;
  }
  return undefined;
}

/**
 * An ISBN looked up for a workspace before there is a product (the phone's scan): the same lookup
 * as planning, through the workspace's connected shops. Undefined when no connected shop can look
 * books up (only Amazon's catalogue can today).
 */
export async function lookupIsbnFor(workspaceId: string, isbn: string): Promise<Book | null | undefined> {
  if (!isIsbn(isbn)) return undefined;
  const accounts = await db()<AccountRow[]>`
    select id, channel, display_name, account_settings from public.channel_accounts
    where workspace_id = ${workspaceId} and deleted_at is null and status in ('healthy','degraded')
    order by created_at`;
  return lookupIsbn(accounts, isbn);
}

function choices(p: ProductForListing): Record<string, ChannelChoice> {
  const c = (p.attributes as Record<string, unknown>).channels;
  return c && typeof c === "object" ? (c as Record<string, ChannelChoice>) : {};
}

/** Only ever a product of this workspace: the ids come from a form. */
export async function saveChoice(
  workspaceId: string,
  productId: string,
  accountId: string,
  choice: ChannelChoice,
): Promise<void> {
  const sql = db();
  await sql`
    update public.products
    set attributes = jsonb_set(
      jsonb_set(attributes, '{channels}', coalesce(attributes->'channels', '{}'::jsonb), true),
      ${["channels", accountId]}::text[],
      -- Answers merge: a form that sends only the category (the answers were already filled, so not
      -- shown as fields) must not wipe them.
      coalesce(attributes->'channels'->${accountId}, '{}'::jsonb) || ${json(sql, choice)}
        || jsonb_build_object('values',
             coalesce(attributes->'channels'->${accountId}->'values', '{}'::jsonb) || ${json(sql, choice.values ?? {})}),
      true)
    where id = ${productId} and workspace_id = ${workspaceId}`;
  // An answer for a shared detail (colour, size, material, brand) fills the product's own detail when
  // it has none, so the next marketplace that asks for it is not asked again.
  const shared = sharedFromAnswers(choice.values ?? {});
  const { brand, ...attrs } = shared;
  if (brand) {
    await sql`update public.products set brand = ${brand}
              where id = ${productId} and workspace_id = ${workspaceId} and coalesce(brand, '') = ''`;
  }
  for (const [key, value] of Object.entries(attrs)) {
    await sql`
      update public.products set attributes = attributes || ${json(sql, { [key]: value })}
      where id = ${productId} and workspace_id = ${workspaceId} and coalesce(attributes->>${key}, '') = ''`;
  }
}

interface AccountRow {
  id: string;
  channel: Channel;
  display_name: string;
  account_settings: Record<string, unknown>;
}

async function planOne(
  p: ProductForListing,
  a: AccountRow,
  saved: ChannelChoice,
  listing: ChannelPlan["listing"],
): Promise<ChannelPlan> {
  const rule = ruleFrom(a.account_settings.defaults as Record<string, unknown> | undefined);
  // A price set on the marketplace itself is that listing's own: show it, not Mastore's.
  const own = listing?.ownPriceMinor;
  const base = {
    priceMinor: own ?? priceFor(Number(p.base_price_minor), rule),
    priceRule: own !== undefined ? `Own price on ${CHANNEL_LABEL[a.channel]}` : describeRule(rule),
    accountId: a.id,
    channel: a.channel,
    label: CHANNEL_LABEL[a.channel],
    accountName: a.display_name,
    categoryLabel: a.channel === "amazon" ? "Amazon product" : "Category",
    listing,
  };
  const empty = {
    category: null,
    suggestions: [],
    canSearch: false,
    requirements: [],
    values: {},
    sources: {},
    missing: [],
    problems: [],
  };
  const connector = getConnector(a.channel);
  if (!connector || !SUPPORTS_PLANNING.has(a.channel)) {
    return {
      ...base,
      ...empty,
      ready: false,
      unavailable: `${CHANNEL_LABEL[a.channel]} publishing from Mastore is coming next.`,
    };
  }
  const loaded = await loadFreshAccount(a.channel, a.id);
  if (!loaded.ok) return { ...base, ...empty, ready: false, unavailable: "Reconnect this account to publish." };
  const shared = sharedDetails(p);

  // Suggestions are kept per title; bumping SUGGEST_VERSION re-suggests for every product after a ranking change.
  const suggestedFor = `${SUGGEST_VERSION}:${p.title}`;
  let suggestions = saved.suggested_for === suggestedFor ? (saved.suggestions ?? []) : [];
  if (saved.suggested_for !== suggestedFor && connector.suggestCategories) {
    const r = await connector.suggestCategories(loaded.context, shared);
    if (r.kind === "ok") {
      suggestions = [...r.value];
      await saveChoice(p.workspace_id, p.id, a.id, { suggestions, suggested_for: suggestedFor });
    }
  }
  const category: CategoryOption | null = saved.category_id
    ? { id: saved.category_id, name: saved.category_name ?? saved.category_id }
    : suggestions[0] && suggestions[0].confident !== false
      ? suggestions[0]
      : null;

  const reqs: Requirement[] = [];
  if (category && connector.categoryRequirements) {
    const r = await connector.categoryRequirements(loaded.context, category.id);
    if (r.kind === "ok") reqs.push(...r.value);
  }
  if (connector.listingQuestions) reqs.push(...connector.listingQuestions(loaded.context));
  const resolved = resolveAll(reqs, shared, saved.values ?? {});

  const problems: string[] = [];
  if (PHOTO_REQUIRED.has(a.channel) && p.photo_urls.length === 0) problems.push("Add at least one photo.");
  if (a.channel === "ebay" && base.priceMinor < 99) problems.push("eBay's minimum price is 99p.");
  if (p.on_hand <= 0) problems.push("Add stock first.");
  if (!category && !NO_CATEGORY.has(a.channel))
    problems.push(a.channel === "amazon" ? "Pick the matching Amazon product." : "Pick a category.");

  // Asked only before the first publish: a gated item would be accepted, then hidden from buyers.
  let blocker: ChannelPlan["blocker"];
  // Amazon's check is per item, so it needs the chosen item; Etsy's is about the shop, so it never waits.
  if (
    connector.listingRestriction &&
    (!listing || listing.status === "error") &&
    (category || a.channel !== "amazon")
  ) {
    const r = await connector.listingRestriction(loaded.context, {
      categoryId: category?.id ?? "",
      ...(p.condition ? { condition: p.condition } : {}),
    });
    if (r.kind === "ok" && r.value) blocker = r.value;
  }

  return {
    ...base,
    ...(blocker ? { blocker } : {}),
    category,
    suggestions,
    canSearch: Boolean(connector.searchCategories),
    requirements: reqs,
    values: resolved.values,
    sources: resolved.sources,
    missing: resolved.missing,
    problems,
    ready: problems.length === 0 && resolved.missing.length === 0 && !blocker,
  };
}

export async function planProduct(
  workspaceId: string,
  productId: string,
): Promise<{ product: ProductForListing; plans: ChannelPlan[] } | null> {
  const found = await getProductForListing(workspaceId, productId);
  if (!found) return null;
  const sql = db();
  const accounts = await sql<AccountRow[]>`
    select id, channel, display_name, account_settings from public.channel_accounts
    where workspace_id = ${workspaceId} and deleted_at is null and status in ('healthy','degraded')
    order by created_at`;
  const product = await learnBook(found, accounts);
  const listings = await sql<
    {
      channel_account_id: string;
      status: string;
      managed: boolean;
      external_listing_id: string;
      last_error: { message?: string; messageForSeller?: string } | null;
      own_fields: string[] | null;
      price_minor: string | null;
      channel_payload: {
        review?: { state?: "processing" | "problem" | "live"; message?: string; badge?: string; action?: SellerAction };
      } | null;
    }[]
  >`
    select channel_account_id, status, managed, external_listing_id, last_error, own_fields, price_minor, channel_payload
    from public.channel_listings where sku_id = ${product.sku_id}`;
  const saved = choices(product);
  const plans = await Promise.all(
    accounts.map((a) => {
      const l = listings.find((x) => x.channel_account_id === a.id);
      return planOne(
        product,
        a,
        saved[a.id] ?? {},
        l
          ? {
              status: l.status,
              externalId: l.external_listing_id,
              managed: l.managed,
              ...((l.last_error?.messageForSeller ?? l.last_error?.message)
                ? { error: (l.last_error?.messageForSeller ?? l.last_error?.message) as string }
                : {}),
              ...(l.channel_payload?.review?.state === "processing" || l.channel_payload?.review?.state === "problem"
                ? {
                    review: {
                      state: l.channel_payload.review.state,
                      ...(l.channel_payload.review.message ? { message: l.channel_payload.review.message } : {}),
                      ...(l.channel_payload.review.badge ? { badge: l.channel_payload.review.badge } : {}),
                      ...(l.channel_payload.review.action ? { action: l.channel_payload.review.action } : {}),
                    },
                  }
                : {}),
              ...(l.own_fields?.includes("price") && l.price_minor !== null
                ? { ownPriceMinor: Number(l.price_minor) }
                : {}),
            }
          : null,
      );
    }),
  );
  return { product, plans };
}

/** The draft one channel receives: shared fields plus only that channel's own hints. */
export function draftFor(p: ProductForListing, plan: ChannelPlan): ListingDraft {
  const shared = sharedDetails(p);
  const hints: Record<string, string> = {};
  if (plan.channel === "ebay" && plan.category) {
    hints.categoryId = plan.category.id;
    for (const [k, v] of Object.entries(plan.values)) hints[`aspect:${k}`] = v;
  }
  if (plan.channel === "etsy" && plan.category) {
    hints.etsy_taxonomy_id = plan.category.id;
    for (const k of ["etsy_who_made", "etsy_is_supply", "etsy_when_made", "etsy_dispatch"])
      if (plan.values[k]) hints[k] = plan.values[k] as string;
  }
  if (plan.channel === "amazon" && plan.category) hints.asin = plan.category.id;
  if (plan.channel === "tiktok" && plan.category) {
    hints.tiktok_category_id = plan.category.id;
    for (const [k, v] of Object.entries(plan.values)) {
      if (k === "tiktok_weight_kg") hints.tiktok_weight_kg = v;
      else if (k === "tiktok_size_cm") hints.tiktok_size_cm = v;
      else hints[`attr:${k}`] = v;
    }
  }
  return {
    sku: p.sku,
    title: p.title,
    description: p.description || p.title,
    priceMinor: plan.priceMinor,
    quantity: p.on_hand,
    condition: (p.condition ?? "used_very_good") as ListingDraft["condition"],
    photoUrls: p.photo_urls,
    ...(shared.brand ? { brand: shared.brand } : {}),
    attributes: { ...(shared.barcode ? { barcode: shared.barcode } : {}) },
    channelHints: { [plan.channel]: hints },
  };
}

/** The seller's "change category" search for one connected account. */
export async function searchCategoriesFor(
  workspaceId: string,
  accountId: string,
  query: string,
): Promise<CategoryOption[]> {
  const [a] = await db()<AccountRow[]>`
    select id, channel, display_name, account_settings from public.channel_accounts
    where id = ${accountId} and workspace_id = ${workspaceId} and deleted_at is null`;
  if (!a) return [];
  const connector = getConnector(a.channel);
  if (!connector?.searchCategories) return [];
  const loaded = await loadFreshAccount(a.channel, a.id);
  if (!loaded.ok) return [];
  const r = await connector.searchCategories(loaded.context, query);
  return r.kind === "ok" ? [...r.value] : [];
}
