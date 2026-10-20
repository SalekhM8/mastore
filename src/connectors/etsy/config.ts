/**
 * Everything the Etsy connector needs from its host. Nothing in this folder reads process.env;
 * the caller builds this object from src/lib/env.ts and hands it in.
 */
export interface EtsyConfig {
  /** The app's API keystring from etsy.com/developers. Also the OAuth client id. */
  readonly keystring: string;
  /** Shared secret shown next to the keystring. Sent with the keystring in x-api-key. */
  readonly sharedSecret?: string;
  /**
   * Etsy requires PKCE. The code verifier is derived from the OAuth state with this secret, so the
   * callback can recompute it without storing anything between the two requests.
   */
  readonly pkceSecret: string;
  /** Signing secret from the webhook portal, `whsec_` prefix included or not. */
  readonly webhookSecret?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export const ETSY_API = "https://api.etsy.com/v3/application";
export const ETSY_TOKEN_URL = "https://api.etsy.com/v3/public/oauth/token";
export const ETSY_CONNECT_URL = "https://www.etsy.com/oauth/connect";

/** Read shop and listings, write listings and inventory, deactivate/delete, read receipts. */
// shops_w: a new shop has no processing profile, and Mastore makes the one the seller's dispatch time needs.
export const SCOPES = ["shops_r", "shops_w", "listings_r", "listings_w", "listings_d", "transactions_r"] as const;

/** Etsy has no marketplace concept; the shop's currency is the marketplace we record. */
export const MARKETPLACE = "ETSY_GB";
