/** What sellers call each marketplace. One list for the web, the phone app and emails. */
export const CHANNEL_NAME: Readonly<Record<string, string>> = {
  ebay: "eBay",
  amazon: "Amazon",
  tiktok: "TikTok Shop",
  etsy: "Etsy",
  depop: "Depop",
  onbuy: "OnBuy",
  // A seller's own website. Wix is the one platform connected so far.
  storefront: "Wix",
  shopify: "Shopify",
  woocommerce: "WooCommerce",
};

export function channelName(channel: string): string {
  return CHANNEL_NAME[channel] ?? channel;
}
