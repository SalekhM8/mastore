/**
 * Everything the WooCommerce connector needs from its host. Nothing in this folder reads process.env;
 * the caller builds this object from src/lib/env.ts and hands it in.
 *
 * There is no Mastore app to register with WooCommerce: every store is the seller's own WordPress
 * site. The seller approves Mastore on their site (WooCommerce's /wc-auth/v1/authorize), and the site
 * sends a REST API key pair to Mastore's keys address. The pair is kept encrypted with the store's
 * address. Each store's webhook secret is derived from `webhookSigningKey` and the store's address,
 * so nothing per store has to be stored to check a webhook.
 */
export interface WooConfig {
  /** Shown to the seller on their site's approval page. */
  readonly appName: string;
  /** Where the site POSTs the new key pair. Must be HTTPS. */
  readonly keysCallbackUrl: string;
  /** Where the site sends webhooks, e.g. https://mastorehq.com/api/webhooks/woocommerce. */
  readonly webhookUrl?: string;
  /** Server secret the per-store webhook secrets are derived from. Changing it breaks every store's webhooks until reconnected. */
  readonly webhookSigningKey: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
  /** Injected for tests: a host's addresses. Defaults to a DNS lookup. */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
}

export const MARKETPLACE = "WOOCOMMERCE";

/**
 * A listing in Mastore is one simple product, or one variation of a variable product:
 * `productId_variationId`, with 0 for a simple product (as WooCommerce's own order lines say).
 */
export function listingId(productId: string | number, variationId: string | number | null | undefined): string {
  const v = variationId === null || variationId === undefined || variationId === "" ? "0" : String(variationId);
  return `${String(productId)}_${v}`;
}

export function splitListingId(id: string): { productId: string; variationId: string } {
  const i = id.indexOf("_");
  return i < 0 ? { productId: id, variationId: "0" } : { productId: id.slice(0, i), variationId: id.slice(i + 1) };
}

const BLOCKED_HOST = /(^|\.)(localhost|local|internal|localdomain|home|lan|test|example|invalid|onion)$/i;

/**
 * The store's address in its one accepted form: `https://host[/path]`, lowercased host, no trailing
 * slash, no port, no query. Null for anything that is not a public HTTPS website: an http address,
 * a bare IP, a port, credentials in the address, or a private name. (WordPress can live in a folder,
 * so a path is kept.)
 */
export function normaliseStore(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || BLOCKED_HOST.test(host)) return null;
  // IPv4 literals and IPv6 literals (bracketed in URLs).
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return null;
  if (!/^[a-z0-9.-]+$/.test(host)) return null;
  const path = u.pathname.replace(/\/+$/, "").replace(/\/wp-admin.*$/i, "");
  if (!/^[A-Za-z0-9/_.~-]*$/.test(path)) return null;
  return `https://${host}${path}`;
}

/** The store's id in Mastore: its address without the scheme (ledger keys refuse a colon). */
export function storeKey(store: string): string {
  return store.replace(/^https:\/\//, "");
}

export function storeFromKey(key: string): string {
  return `https://${key}`;
}
