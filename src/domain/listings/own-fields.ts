/**
 * Per-listing exceptions to "one product, every marketplace". A listing follows the product for
 * title, price and description, except the fields it keeps as its own: ones the seller set on the
 * marketplace, or chose not to send there from Mastore. Stock is never one of them. Pure.
 */

export const OWN_FIELDS = ["title", "price", "description"] as const;
export type OwnField = (typeof OWN_FIELDS)[number];

export function isOwnField(v: string): v is OwnField {
  return (OWN_FIELDS as readonly string[]).includes(v);
}

/** The ownable fields a Mastore edit touches. `priceMinor` is the price field. */
export function fieldsTouched(changes: Readonly<Record<string, unknown>>): OwnField[] {
  const out: OwnField[] = [];
  if (changes.title !== undefined) out.push("title");
  if (changes.priceMinor !== undefined) out.push("price");
  if (changes.description !== undefined) out.push("description");
  return out;
}

/** A Mastore edit with this listing's own fields taken out. */
export function withoutOwn(
  changes: Readonly<Record<string, unknown>>,
  own: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...changes };
  if (own.includes("title")) delete out.title;
  if (own.includes("price")) delete out.priceMinor;
  if (own.includes("description")) delete out.description;
  return out;
}

function sameTitle(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

/**
 * Which fields the seller changed on the marketplace: the live value differs from the last value
 * Mastore knew for this listing, and is not simply the value Mastore is about to send (an echo of
 * our own edit arriving before we recorded it).
 *
 * Amazon titles come from Amazon's catalogue, not from the seller, so they are never compared.
 */
export function changedOnMarketplace(input: {
  readonly channel: string;
  readonly lastKnown: { readonly priceMinor: number | null; readonly title: string | null };
  readonly live: { readonly priceMinor: number; readonly title: string };
  readonly mastore?: { readonly priceMinor?: number; readonly title?: string };
}): OwnField[] {
  const out: OwnField[] = [];
  const { lastKnown, live, mastore } = input;
  if (
    live.priceMinor > 0 &&
    lastKnown.priceMinor !== null &&
    live.priceMinor !== lastKnown.priceMinor &&
    live.priceMinor !== mastore?.priceMinor
  ) {
    out.push("price");
  }
  if (
    input.channel !== "amazon" &&
    live.title &&
    lastKnown.title &&
    !sameTitle(live.title, lastKnown.title) &&
    !(mastore?.title && sameTitle(live.title, mastore.title))
  ) {
    out.push("title");
  }
  return out;
}
