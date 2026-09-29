/**
 * Everything the Depop connector needs from its host. Nothing in this folder reads process.env;
 * the caller builds this object from src/lib/env.ts and hands it in.
 */
export interface DepopConfig {
  /** OAuth client id issued by Depop for the cross-listing (OAuth 2.0) model. */
  readonly clientId: string;
  readonly clientSecret: string;
  /** Depop requires PKCE; the verifier is derived from the OAuth state with this secret. */
  readonly pkceSecret: string;
  /** Staging has its own keys and hosts; production is partnerapi.depop.com. */
  readonly env: "staging" | "production";
  /** Secret returned once when the webhook configuration was created. Signs every delivery. */
  readonly webhookSecret?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export function apiBase(cfg: DepopConfig): string {
  return cfg.env === "staging" ? "https://partnerapi-staging.depop.com" : "https://partnerapi.depop.com";
}

export const CONSENT_URL = "https://www.depop.com/settings/oauth/apps/";

/** Identify the shop, read and write listings, read orders. Offers and boosting are not requested. */
export const SCOPES = ["shop_read", "products_read", "products_write", "orders_read"] as const;

export const MARKETPLACE = "DEPOP_GB";
