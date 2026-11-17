/**
 * Everything the Wix connector needs from its host. Nothing in this folder reads process.env; the
 * caller builds this object from src/lib/env.ts and hands it in.
 *
 * Mastore is one Wix app. A seller installs it on their site; Wix then knows the pair as an "app
 * instance", and its id is the only per-seller value kept. Access tokens are minted from the app id,
 * the app secret and that instance id whenever one is needed, so there is no refresh token to lose.
 */
export interface WixConfig {
  readonly appId: string;
  readonly appSecret: string;
  /** PEM public key from the app dashboard's Webhooks page. Without it every webhook is rejected. */
  readonly webhookPublicKey?: string;
  /** The share-install-link id: needed for the install link while the app is not listed in the App Market. */
  readonly shareUrlId?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export const API = "https://www.wixapis.com";
export const INSTALLER = "https://www.wix.com/app-installer";

/** Wix Stores' own app id, the same on both catalogue versions. Order lines from anything else are not stock. */
export const STORES_APP_ID = "215238eb-22a5-4c36-9e7b-e7c08025e04e";

/** The variant id Wix gives a product that has no variants. */
export const NO_VARIANT = "00000000-0000-0000-0000-000000000000";

export const MARKETPLACE = "WIX";

/**
 * A listing in Mastore is one variant of one Wix product. The two ids are joined with "_", never
 * ":", because the stock ledger builds its once-only keys from these ids and refuses a colon.
 */
export function listingId(productId: string, variantId: string | null | undefined): string {
  return `${productId}_${variantId?.trim() ? variantId : NO_VARIANT}`;
}

export function splitListingId(id: string): { productId: string; variantId: string } {
  const i = id.indexOf("_");
  return i < 0 ? { productId: id, variantId: NO_VARIANT } : { productId: id.slice(0, i), variantId: id.slice(i + 1) };
}
