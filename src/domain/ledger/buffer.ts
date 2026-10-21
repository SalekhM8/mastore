import type { Channel, ItemType } from "../channels/types";

/**
 * Hold back: a shop that applies stock slowly (Amazon takes 5 to 15 minutes) is shown a few fewer
 * than Mastore has, so the last units sell where stock moves at once and the same unit is never sold
 * twice. Mastore's own count stays the real one; only what that shop is sent changes. One-off items
 * are never held back: holding back their single unit would hide them from that shop altogether.
 */

/** Amazon by default holds back 1; every other shop 0, unless the seller sets it. */
export function bufferFor(channel: Channel, defaults: Readonly<Record<string, unknown>> | undefined): number {
  const set = Number(defaults?.stock_buffer);
  if (defaults?.stock_buffer !== undefined && Number.isInteger(set) && set >= 0) return set;
  return channel === "amazon" ? 1 : 0;
}

/** What one shop is sent for a real count. */
export function shownQuantity(onHand: number, buffer: number, itemType: ItemType): number {
  const held = itemType === "stocked" ? buffer : 0;
  return Math.max(onHand - held, 0);
}

/** The real count a shop's own number implies, when the seller changed it on that shop. */
export function onHandFromShown(shown: number, buffer: number, itemType: ItemType): number {
  if (itemType !== "stocked" || shown <= 0) return Math.max(shown, 0);
  return shown + buffer;
}

/**
 * Why a shop shows fewer than Mastore has, in the seller's words, or null when it shows the real
 * count. "Shows 2: 1 held back on Amazon so the last unit can't sell twice."
 */
export function holdBackNote(
  onHand: number,
  buffer: number,
  itemType: ItemType,
  shopLabel: string,
): { shown: number; held: number; text: string } | null {
  const shown = shownQuantity(onHand, buffer, itemType);
  const held = Math.max(onHand, 0) - shown;
  if (held <= 0) return null;
  return {
    shown,
    held,
    text: `Shows ${shown}: ${held} held back on ${shopLabel} so the last ${held === 1 ? "unit" : "units"} can't sell twice.`,
  };
}
