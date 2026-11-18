/**
 * Everything the Shopify connector needs from its host. Nothing in this folder reads process.env; the
 * caller builds this object from src/lib/env.ts and hands it in.
 *
 * Mastore is one public Shopify app (Partners / Dev Dashboard). A seller installs it on their store
 * with the authorization code grant; Shopify then issues an expiring offline token (one hour) and a
 * refresh token (90 days, rotated on every refresh). Both are kept encrypted with the store's domain
 * and the stock location Mastore manages.
 */
export interface ShopifyConfig {
  /** The app's client id ("API key"). */
  readonly apiKey: string;
  /** The app's client secret. Signs the install callback and every webhook. */
  readonly apiSecret: string;
  /** Where Shopify sends webhooks for stores that connect, e.g. https://mastorehq.com/api/webhooks/shopify. */
  readonly webhookUrl?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Injected for tests: the idempotency key for inventory writes. Defaults to crypto.randomUUID. */
  readonly uuid?: () => string;
}

/** The Admin API version every call is pinned to. Supported until 16 Oct 2027; move up before then. */
export const API_VERSION = "2026-10";

/**
 * What Mastore asks for at install. Orders are read for stock only (no customer fields are queried),
 * but order access still needs Shopify's protected customer data approval (level 1) for a public app.
 * Publications: a product made through the API is on no sales channel until it is published.
 */
export const SCOPES = [
  "read_products",
  "write_products",
  "read_inventory",
  "write_inventory",
  "read_locations",
  "read_orders",
  "read_publications",
  "write_publications",
] as const;

export const MARKETPLACE = "SHOPIFY";

/** A store's own address. Anchored at both ends, as Shopify's docs require. */
const SHOP_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\.myshopify\.com$/;

/**
 * The seller's store as Shopify names it, lowercased: `name.myshopify.com`. Accepts what a seller is
 * likely to paste (the bare name, the admin address, a URL with a path). Null for anything else,
 * including custom domains: only the myshopify.com address identifies a store to the API.
 */
export function normaliseShop(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https?:\/\//, "");
  // admin.shopify.com/store/<name>/... is the new admin's address for a store.
  const admin = /^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/.exec(s);
  if (admin?.[1]) return `${admin[1]}.myshopify.com`;
  s = s.split(/[/?#]/)[0] ?? "";
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) s = `${s}.myshopify.com`;
  return SHOP_RE.test(s) ? s : null;
}

/** Shopify's global ids look like gid://shopify/ProductVariant/123. Mastore keeps the number. */
export function numericId(gid: string | number | null | undefined): string {
  if (gid === null || gid === undefined) return "";
  const s = String(gid);
  const i = s.lastIndexOf("/");
  return i < 0 ? s : s.slice(i + 1);
}

export function gid(kind: "Product" | "ProductVariant" | "InventoryItem" | "Location" | "Order", id: string): string {
  return id.startsWith("gid://") ? id : `gid://shopify/${kind}/${id}`;
}

/**
 * A listing in Mastore is one variant of one Shopify product: `productId_variantId`, both numeric.
 * Joined with "_", never ":", because the stock ledger builds its once-only keys from these ids.
 */
export function listingId(productId: string | number, variantId: string | number): string {
  return `${numericId(productId)}_${numericId(variantId)}`;
}

export function splitListingId(id: string): { productId: string; variantId: string } {
  const i = id.indexOf("_");
  return i < 0 ? { productId: id, variantId: "" } : { productId: id.slice(0, i), variantId: id.slice(i + 1) };
}
