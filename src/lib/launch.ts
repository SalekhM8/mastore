import { channelName } from "@/domain/channels/names";
import type { Channel } from "@/domain/channels/types";
import { env } from "./env";

/**
 * Which marketplaces a seller can connect today. A marketplace is listed only once a real seller can
 * connect it and its journeys have been run against the live marketplace. Depop is waiting on Depop's
 * API approval and OnBuy has not been tested, so neither is offered.
 */
export const LIVE_CHANNELS = ["ebay", "amazon", "etsy"] as const satisfies readonly Channel[];

/** TikTok only lets a published app connect to real shops. */
export function tiktokPublished(): boolean {
  return env().TIKTOK_APP_PUBLISHED;
}

/** Billing-exempt (founder and test) workspaces can connect TikTok's development shops before publishing. */
export function canConnect(channel: Channel, exempt: boolean): boolean {
  if ((LIVE_CHANNELS as readonly string[]).includes(channel)) return true;
  if (channel === "tiktok") return tiktokPublished() || exempt;
  // Wix (the own-website slot): open to every seller once Mastore's Wix app keys are set (its journeys
  // passed on a live Wix site, 17-19 Nov 2026).
  if (channel === "storefront") return Boolean(env().WIX_APP_ID && env().WIX_APP_SECRET);
  // WooCommerce: open to every seller (journeys passed on a live store, 19 Nov 2026). Nothing to register.
  if (channel === "woocommerce") return true;
  // Shopify: founder and test workspaces only, and not mentioned on the site. Parked 20 Nov 2026: the App
  // Store needs Shopify billing (not Stripe), install started from Shopify with OAuth first, and an
  // embedded app. Until then a Shopify seller can only be set up by hand on a custom-distribution app.
  if (channel === "shopify") return exempt && Boolean(env().SHOPIFY_API_KEY && env().SHOPIFY_API_SECRET);
  return exempt;
}

/** Where connecting each marketplace starts, in the order the Marketplaces page offers them. */
export const CONNECT = [
  { channel: "ebay", href: "/connect/ebay/start" },
  { channel: "amazon", href: "/connect/amazon/start" },
  { channel: "etsy", href: "/connect/etsy/start" },
  { channel: "tiktok", href: "/connect/tiktok/start" },
  // Shown only where canConnect allows it.
  { channel: "storefront", href: "/connect/storefront/start" },
  { channel: "shopify", href: "/connect/shopify/start" },
  { channel: "woocommerce", href: "/connect/woocommerce/start" },
] as const satisfies readonly { channel: Channel; href: string }[];

/** The marketplaces this workspace can connect today, named, with where connecting starts. */
export function connectable(exempt: boolean): { channel: Channel; name: string; href: string }[] {
  return CONNECT.filter((c) => canConnect(c.channel, exempt)).map((c) => ({
    channel: c.channel,
    name: channelName(c.channel),
    href: c.href,
  }));
}

/**
 * Shopify and WooCommerce: every seller's store has its own address, asked for before the seller is
 * sent there to approve Mastore. The same words on the web (/connect/[channel]/shop) and in the app.
 * The connect start checks the address with the connector's own rule (`shopAddress`).
 */
export const SHOP_ADDRESS = {
  shopify: {
    title: "Connect Shopify",
    description: "Shopify asks you to approve Mastore on your own store. Enter its address to go there.",
    label: "Store address",
    placeholder: "your-store.myshopify.com",
    hint: "Your myshopify.com address, found in Shopify under Settings → Domains. Your store name on its own works too.",
  },
  woocommerce: {
    title: "Connect WooCommerce",
    description:
      "WooCommerce asks you to approve Mastore on your own website. Enter your shop's address to go there; you will need to sign in to WordPress as an administrator.",
    label: "Shop address",
    placeholder: "https://www.your-shop.co.uk",
    hint: "The address your shop is on. It must start with https:// (a secure site).",
  },
} as const satisfies Partial<
  Record<Channel, { title: string; description: string; label: string; placeholder: string; hint: string }>
>;

/** The store-address question for a channel that asks one, else null. */
export function shopAddressAsk(channel: string): (typeof SHOP_ADDRESS)[keyof typeof SHOP_ADDRESS] | null {
  return channel === "shopify" || channel === "woocommerce" ? SHOP_ADDRESS[channel] : null;
}
