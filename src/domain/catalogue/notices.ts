/**
 * What the seller is told after a change to a product. The web's forms and the phone app say the
 * same thing for the same change, so both build their notice here.
 */

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/** `editWhere`: where the seller changes the type ("under Edit details" on the web). */
export function stockSetNotice(
  r: { onHand: number; updates: number; unchanged: boolean; madeStocked: boolean },
  editWhere = "under Edit details",
): string {
  const switched = r.madeStocked
    ? ` It is now a stocked item, because you have more than 1. Change this ${editWhere}.`
    : "";
  if (r.unchanged) return `Stock already at that number.${switched}`;
  return `Stock set to ${r.onHand}. ${plural(r.updates, "marketplace update")} sent.${switched}`;
}

export function endingNotice(label: string): string {
  return `Ending on ${label}. Your stock and other marketplaces are unchanged. You can publish to ${label} again later.`;
}

export function retryNotice(r: { label: string; republished: boolean }): string {
  return r.republished
    ? `Publishing to ${r.label}.`
    : `${r.label}: sending the current stock again. The row below updates by itself.`;
}

export function startSyncingNotice(r: { label: string; quantity: number }): string {
  return `Mastore now keeps ${r.label} in sync. It is being set to ${r.quantity} in stock.`;
}

export function followNotice(label: string, field: "title" | "price" | "description"): string {
  return `${label} now uses the product's ${field}.`;
}

export function ownNotice(label: string, values: { priceMinor?: number; title?: string }): string {
  const parts = [
    ...(values.priceMinor !== undefined ? [`price set to £${(values.priceMinor / 100).toFixed(2)}`] : []),
    ...(values.title ? ["title changed"] : []),
  ];
  return `${label} only: ${parts.join(", ")}. Your product and other marketplaces are unchanged.`;
}

export function removedNotice(r: { title: string; ending: number }): string {
  return `${r.title} removed.${r.ending ? ` Ending ${plural(r.ending, "listing")}.` : " It wasn't live anywhere Mastore syncs."} You can restore it from Removed for 30 days.`;
}

export function restoredNotice(title: string): string {
  return `${title} restored. Listings ended when you removed it stay ended: set the stock, then publish it where you want to sell it.`;
}

export function savedNotice(r: { changed: boolean; updated: number; kept: number }): string {
  if (!r.changed) return "Saved. Nothing that the marketplaces show was changed.";
  const kept = r.kept > 0 ? `, ${r.kept} kept as ${r.kept === 1 ? "it was" : "they were"}` : "";
  return `Saved. ${plural(r.updated, "listing")} updated${kept}.`;
}

/** After the import check, as the web says it. */
export function reviewNotice(r: { syncing: number; merged: number; madeStocked: number }): string {
  return [
    `Mastore now keeps ${plural(r.syncing, "more listing")} in sync.`,
    r.merged ? `${r.merged} item${r.merged === 1 ? " is" : "s are"} now one product across marketplaces.` : "",
    r.madeStocked
      ? `${r.madeStocked} one-off item${r.madeStocked === 1 ? " is" : "s are"} now stocked, because you have more than 1.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
