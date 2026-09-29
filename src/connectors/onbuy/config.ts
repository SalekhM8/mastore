/**
 * Everything the OnBuy connector needs from its host. Nothing in this folder reads process.env;
 * the caller builds this object from src/lib/env.ts and hands it in.
 *
 * OnBuy has no app-level OAuth: each seller pastes the consumer key and secret key from their
 * Seller Control Panel, and those live in the encrypted credential bundle. The only app-level
 * value is the optional Provider-Token OnBuy issues to listed integration partners.
 */
export interface OnBuyConfig {
  readonly providerToken?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export const API = "https://api.onbuy.com/v2";

/** OnBuy UK. */
export const SITE_ID = 2000;

export const MARKETPLACE = "ONBUY_GB";
