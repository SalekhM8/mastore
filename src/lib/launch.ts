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
  return exempt;
}
