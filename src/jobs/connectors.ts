import { AmazonConnector } from "@/connectors/amazon";
import type { ChannelConnector } from "@/connectors/contract";
import { DepopConnector } from "@/connectors/depop";
import { EbayConnector } from "@/connectors/ebay";
import { EtsyConnector } from "@/connectors/etsy";
import { FakeConnector } from "@/connectors/fake";
import { OnBuyConnector } from "@/connectors/onbuy";
import { TikTokConnector } from "@/connectors/tiktok";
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
    case "storefront":
      return new FakeConnector();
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
  storefront: "Storefront",
};
