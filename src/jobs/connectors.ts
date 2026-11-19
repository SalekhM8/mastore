import { AmazonConnector } from "@/connectors/amazon";
import type { ChannelConnector } from "@/connectors/contract";
import { DepopConnector } from "@/connectors/depop";
import { EbayConnector } from "@/connectors/ebay";
import { EtsyConnector } from "@/connectors/etsy";
import { FakeConnector } from "@/connectors/fake";
import { OnBuyConnector } from "@/connectors/onbuy";
import { ShopifyConnector, shopifyEventId, shopifySignatureValid } from "@/connectors/shopify";
import { TikTokConnector } from "@/connectors/tiktok";
import { WixConnector } from "@/connectors/wix";
import { decodeEvent } from "@/connectors/wix/webhooks";
import { WooCommerceConnector } from "@/connectors/woocommerce";
import { eventIdOf as wooEventId } from "@/connectors/woocommerce/webhooks";
import type { Channel } from "@/domain/channels/types";
import { env } from "@/lib/env";

/**
 * The one place a channel name becomes a connector instance. Jobs ask here; nothing else
 * constructs connectors. Tests replace the registry with setConnector().
 */

const overrides = new Map<Channel, ChannelConnector>();
let ebay: EbayConnector | undefined;
let amazon: AmazonConnector | undefined;
let etsy: EtsyConnector | undefined;
let tiktok: TikTokConnector | undefined;
let depop: DepopConnector | undefined;
let onbuy: OnBuyConnector | undefined;
let wix: WixConnector | undefined;
let shopify: ShopifyConnector | undefined;
let woocommerce: WooCommerceConnector | undefined;

export function getConnector(channel: Channel): ChannelConnector | null {
  const o = overrides.get(channel);
  if (o) return o;
  switch (channel) {
    case "ebay": {
      const e = env();
      if (!e.EBAY_CLIENT_ID || !e.EBAY_CLIENT_SECRET || !e.EBAY_RUNAME) return null;
      ebay ??= new EbayConnector({
        clientId: e.EBAY_CLIENT_ID,
        clientSecret: e.EBAY_CLIENT_SECRET,
        ruName: e.EBAY_RUNAME,
        env: e.EBAY_ENV,
        ...(e.EBAY_DELETION_VERIFICATION_TOKEN
          ? { deletionVerificationToken: e.EBAY_DELETION_VERIFICATION_TOKEN }
          : {}),
        webhookEndpointUrl: `${e.APP_URL}/api/webhooks/ebay`,
        ...(e.EBAY_DEV_ID ? { devId: e.EBAY_DEV_ID } : {}),
      });
      return ebay;
    }
    case "amazon": {
      const e = env();
      if (!e.AMAZON_CLIENT_ID || !e.AMAZON_CLIENT_SECRET || !e.AMAZON_APP_ID) return null;
      amazon ??= new AmazonConnector({
        clientId: e.AMAZON_CLIENT_ID,
        clientSecret: e.AMAZON_CLIENT_SECRET,
        appId: e.AMAZON_APP_ID,
        env: e.AMAZON_ENV,
        draft: e.AMAZON_APP_DRAFT,
        ...(e.AMAZON_FORWARD_SECRET ? { forwardSecret: e.AMAZON_FORWARD_SECRET } : {}),
        ...(e.AMAZON_NOTIFICATION_DESTINATION_ID
          ? { notificationDestinationId: e.AMAZON_NOTIFICATION_DESTINATION_ID }
          : {}),
      });
      return amazon;
    }
    case "etsy": {
      const e = env();
      if (!e.ETSY_KEYSTRING) return null;
      etsy ??= new EtsyConnector({
        keystring: e.ETSY_KEYSTRING,
        ...(e.ETSY_SHARED_SECRET ? { sharedSecret: e.ETSY_SHARED_SECRET } : {}),
        pkceSecret: e.OAUTH_STATE_SECRET,
        ...(e.ETSY_WEBHOOK_SECRET ? { webhookSecret: e.ETSY_WEBHOOK_SECRET } : {}),
      });
      return etsy;
    }
    case "tiktok": {
      const e = env();
      if (!e.TIKTOK_APP_KEY || !e.TIKTOK_APP_SECRET) return null;
      tiktok ??= new TikTokConnector({
        appKey: e.TIKTOK_APP_KEY,
        appSecret: e.TIKTOK_APP_SECRET,
        env: e.TIKTOK_ENV,
        ...(e.TIKTOK_SERVICE_ID ? { serviceId: e.TIKTOK_SERVICE_ID } : {}),
      });
      return tiktok;
    }
    case "depop": {
      const e = env();
      if (!e.DEPOP_CLIENT_ID || !e.DEPOP_CLIENT_SECRET) return null;
      depop ??= new DepopConnector({
        clientId: e.DEPOP_CLIENT_ID,
        clientSecret: e.DEPOP_CLIENT_SECRET,
        pkceSecret: e.OAUTH_STATE_SECRET,
        env: e.DEPOP_ENV,
        ...(e.DEPOP_WEBHOOK_SECRET ? { webhookSecret: e.DEPOP_WEBHOOK_SECRET } : {}),
      });
      return depop;
    }
    case "onbuy": {
      const e = env();
      if (!e.ONBUY_ENABLED) return null;
      onbuy ??= new OnBuyConnector({ ...(e.ONBUY_PROVIDER_TOKEN ? { providerToken: e.ONBUY_PROVIDER_TOKEN } : {}) });
      return onbuy;
    }
    // A seller's own website. Wix is the one platform connected so far; without its keys this slot
    // stays the stand-in connector the tests use.
    case "storefront": {
      const e = env();
      if (!e.WIX_APP_ID || !e.WIX_APP_SECRET) return new FakeConnector();
      wix ??= new WixConnector({
        appId: e.WIX_APP_ID,
        appSecret: e.WIX_APP_SECRET,
        ...(e.WIX_WEBHOOK_PUBLIC_KEY ? { webhookPublicKey: e.WIX_WEBHOOK_PUBLIC_KEY } : {}),
        ...(e.WIX_SHARE_URL_ID ? { shareUrlId: e.WIX_SHARE_URL_ID } : {}),
      });
      return wix;
    }
    // A seller's own Shopify store, through Mastore's public Shopify app. Without the app's keys this
    // channel is the stand-in connector, as Wix's slot is.
    case "shopify": {
      const e = env();
      if (!e.SHOPIFY_API_KEY || !e.SHOPIFY_API_SECRET) return new FakeConnector();
      shopify ??= new ShopifyConnector({
        apiKey: e.SHOPIFY_API_KEY,
        apiSecret: e.SHOPIFY_API_SECRET,
        webhookUrl: `${e.APP_URL}/api/webhooks/shopify`,
      });
      return shopify;
    }
    // A seller's own WooCommerce site. There is no app to register: each store sends its own key pair.
    case "woocommerce": {
      const e = env();
      woocommerce ??= new WooCommerceConnector({
        appName: "Mastore",
        keysCallbackUrl: `${e.APP_URL}/api/connect/woocommerce/keys`,
        webhookUrl: `${e.APP_URL}/api/webhooks/woocommerce`,
        webhookSigningKey: e.OAUTH_STATE_SECRET,
      });
      return woocommerce;
    }
    default:
      return null;
  }
}

/** Test seam. */
export function setConnector(channel: Channel, connector: ChannelConnector | null): void {
  if (connector) overrides.set(channel, connector);
  else overrides.delete(channel);
}

export const CHANNEL_LABEL: Record<Channel, string> = {
  ebay: "eBay",
  amazon: "Amazon",
  tiktok: "TikTok Shop",
  vinted: "Vinted",
  depop: "Depop",
  etsy: "Etsy",
  onbuy: "OnBuy",
  storefront: "Wix",
  shopify: "Shopify",
  woocommerce: "WooCommerce",
};

/**
 * A delivery's own event id, for channels whose body does not carry one the route can find: Wix
 * sends a signed token; Shopify and WooCommerce put it in headers (their bodies' `id` is the order's
 * or product's, shared by every event about it). The webhook route uses it so a marketplace's
 * retries of one event are stored once. Null for the rest.
 */
export function eventIdInBody(
  channel: string,
  body: string,
  headers: Readonly<Record<string, string>> = {},
): string | null {
  if (channel === "storefront") return decodeEvent(body)?.eventId ?? null;
  if (channel === "shopify") return shopifyEventId(headers);
  if (channel === "woocommerce") return wooEventId(headers);
  return null;
}

/**
 * Channels that must refuse an unsigned delivery while the request is still open. Shopify requires a
 * 401 for a bad signature on its privacy webhooks (and checks it in app review); everything else is
 * verified after the acknowledgement, in the ingest job. False means the delivery may be stored.
 */
export function refuseUnsigned(channel: string, body: string, headers: Readonly<Record<string, string>>): boolean {
  if (channel !== "shopify") return false;
  const secret = env().SHOPIFY_API_SECRET;
  return !secret || !shopifySignatureValid(secret, headers, body);
}
