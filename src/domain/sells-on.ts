/** The answers to "Where do you sell?" at sign-up. Tells us who a new seller is before they connect anything. */
export const SELLS_ON = [
  { id: "ebay", label: "eBay" },
  { id: "etsy", label: "Etsy" },
  { id: "amazon", label: "Amazon" },
  { id: "tiktok", label: "TikTok Shop" },
  { id: "depop", label: "Depop" },
  { id: "vinted", label: "Vinted" },
  { id: "website", label: "My own website" },
  { id: "other", label: "Somewhere else" },
  { id: "none", label: "Not selling yet" },
] as const;

export type SellsOn = (typeof SELLS_ON)[number]["id"];

/** Keeps only known answers, in the listed order, once each. */
export function sellsOn(input: readonly unknown[]): SellsOn[] {
  return SELLS_ON.map((o) => o.id).filter((id) => input.includes(id));
}

export function sellsOnLabels(ids: readonly SellsOn[]): string {
  return ids.map((id) => SELLS_ON.find((o) => o.id === id)?.label ?? id).join(", ");
}
