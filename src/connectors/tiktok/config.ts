/**
 * Everything the TikTok Shop connector needs from its host. Nothing in this folder reads
 * process.env; the caller builds this object from src/lib/env.ts and hands it in.
 */
export interface TikTokConfig {
  /** App key from Partner Center. Also signs every request and every webhook. */
  readonly appKey: string;
  readonly appSecret: string;
  /** Service id of the app in Partner Center; the seller-facing authorisation link is keyed by it. */
  readonly serviceId?: string;
  /** The sandbox stopped working at API version 202309; production is the only real target. */
  readonly env: "sandbox" | "production";
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export interface TikTokEndpoints {
  readonly api: string;
  readonly auth: string;
  readonly consent: string;
}

export function endpoints(cfg: TikTokConfig): TikTokEndpoints {
  const sandbox = cfg.env === "sandbox";
  return {
    api: sandbox ? "https://open-api-sandbox.tiktokglobalshop.com" : "https://open-api.tiktokglobalshop.com",
    auth: sandbox ? "https://auth-sandbox.tiktok-shops.com/api/v2" : "https://auth.tiktok-shops.com/api/v2",
    consent: cfg.serviceId
      ? `https://services.tiktokshop.com/open/authorize?service_id=${encodeURIComponent(cfg.serviceId)}`
      : `https://auth.tiktok-shops.com/oauth/authorize?app_key=${encodeURIComponent(cfg.appKey)}`,
  };
}

/** Paths are versioned per endpoint; 202309 is the floor and what every call here uses. */
export const V = "202309";

export const UK_REGION = "GB";
