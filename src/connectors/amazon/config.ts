/**
 * Everything the Amazon connector needs from its host. Nothing in this folder reads process.env;
 * the caller builds this object from src/lib/env.ts and hands it in.
 */
export interface AmazonConfig {
  /** Login with Amazon client id from the app client's LWA credentials. */
  readonly clientId: string;
  readonly clientSecret: string;
  /** The Solution Provider Portal application id (amzn1.sp.solution.…). Goes in the consent URL. */
  readonly appId: string;
  /** Sandbox calls the SP-API sandbox host. Authorisation always happens on real Seller Central. */
  readonly env: "sandbox" | "production";
  /** While the app is in Draft in the portal, consent URLs must carry version=beta. */
  readonly draft: boolean;
  /**
   * Amazon cannot call an HTTPS endpoint directly: notifications land in SQS or EventBridge and a
   * small forwarder posts them to our webhook, signing the body with this secret (HMAC-SHA256, hex).
   */
  readonly forwardSecret?: string;
  /** The Notifications API destination (our SQS queue), registered once. Sellers are subscribed to it on connect. */
  readonly notificationDestinationId?: string;
  /** Injected for tests. Defaults to global fetch. */
  readonly fetch?: typeof fetch;
  /** Pause between listing reads in one check, to stay under Amazon's rate. Tests set 0. Default 250. */
  readonly paceMs?: number;
  /** Injected for tests. Defaults to `() => new Date()`. */
  readonly now?: () => Date;
}

export interface AmazonEndpoints {
  readonly api: string;
  /** LWA token server. Same for sandbox and production. */
  readonly lwa: string;
  /** Seller Central consent page for the UK. */
  readonly consent: string;
}

export function endpoints(env: AmazonConfig["env"]): AmazonEndpoints {
  return {
    api:
      env === "sandbox" ? "https://sandbox.sellingpartnerapi-eu.amazon.com" : "https://sellingpartnerapi-eu.amazon.com",
    lwa: "https://api.amazon.com/auth/o2/token",
    consent: "https://sellercentral.amazon.co.uk/apps/authorize/consent",
  };
}

/** Amazon.co.uk. One marketplace per connected account in v1. */
export const UK_MARKETPLACE_ID = "A1F83G8C2ARO7P";

/** Grantless scope for the Notifications API destination calls. */
export const NOTIFICATIONS_SCOPE = "sellingpartnerapi::notifications";

/** Seller-fulfilled stock lives under this fulfillment channel code. */
export const MFN_CHANNEL = "DEFAULT";
