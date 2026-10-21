/** What sellers call each marketplace. One list for the web, the phone app and emails. */
export const CHANNEL_NAME: Readonly<Record<string, string>> = {
  ebay: "eBay",
  amazon: "Amazon",
  tiktok: "TikTok Shop",
  etsy: "Etsy",
  depop: "Depop",
  onbuy: "OnBuy",
};

export function channelName(channel: string): string {
  return CHANNEL_NAME[channel] ?? channel;
}
