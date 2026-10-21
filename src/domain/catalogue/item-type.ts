import type { ItemType } from "../channels/types";

/**
 * One-off or stocked. A one-off item is a single piece (sold means gone, and no shop holds it back);
 * a stocked item has several of the same. Setting more than 1 in stock on a one-off item means the
 * seller has more of them, so it becomes stocked. Nothing switches it back by itself.
 */
export function itemTypeForStock(current: ItemType, quantity: number): ItemType {
  return current === "unique" && quantity > 1 ? "stocked" : current;
}

export const ITEM_TYPE_LABEL: Record<ItemType, string> = {
  unique: "One-off item",
  stocked: "Stocked item",
};

export const ITEM_TYPE_HELP: Record<ItemType, string> = {
  unique: "A single piece. When it sells it is ended everywhere, and no marketplace holds it back.",
  stocked: "You have several of the same. Each sale takes one off, and a slow marketplace can be shown a few fewer.",
};
