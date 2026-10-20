/**
 * One product, many marketplaces. A seller describes a product once (title, description, photos,
 * price, stock, condition and the shared details below). Each marketplace then asks for its own
 * "required details" (eBay item specifics, Etsy's who/when questions, TikTok attributes...). This
 * module fills those from the shared details so the seller is only asked about real gaps.
 *
 * Pure: no I/O. Connectors describe requirements; this decides values.
 */

/** Details every marketplace asks for in its own words. Entered once per product. */
export interface SharedDetails {
  readonly title: string;
  readonly description?: string;
  readonly brand?: string;
  readonly colour?: string;
  readonly size?: string;
  readonly material?: string;
  readonly barcode?: string;
  readonly condition?: string;
  /** Books: known from the ISBN (the catalogue record), never typed by the seller. */
  readonly author?: string;
  readonly language?: string;
}

export const SHARED_DETAIL_KEYS = ["brand", "colour", "size", "material"] as const;
export type SharedDetailKey = (typeof SHARED_DETAIL_KEYS)[number] | "author" | "language" | "title";

/** ISBN-13 (978/979) or ISBN-10: the product is a book. */
export function isIsbn(barcode: string | undefined): boolean {
  const b = (barcode ?? "").replace(/[\s-]/g, "");
  return /^97[89]\d{10}$/.test(b) || /^\d{9}[\dXx]$/.test(b);
}

export interface Requirement {
  /** The marketplace's own name for the field, e.g. eBay "Colour", Etsy "who_made". */
  readonly name: string;
  /** Shown to the seller. Defaults to name. */
  readonly label?: string;
  readonly required: boolean;
  /** When the marketplace only accepts listed values. */
  readonly selectionOnly?: boolean;
  /** Accepted or suggested values; for selection-only fields, the only valid ones. */
  readonly values?: readonly string[];
  /** Value labels for selection-only fields, same order as values. */
  readonly valueLabels?: readonly string[];
  /** Shop-level default from the channel account settings, applied when the product has none. */
  readonly defaultValue?: string;
}

const NAME_TO_SHARED: Record<string, SharedDetailKey | "barcode"> = {
  brand: "brand",
  colour: "colour",
  color: "colour",
  "main colour": "colour",
  "main color": "colour",
  size: "size",
  "uk size": "size",
  "uk shoe size": "size",
  "size (women's)": "size",
  "size (men's)": "size",
  "size type": "size",
  material: "material",
  "upper material": "material",
  "outer shell material": "material",
  ean: "barcode",
  upc: "barcode",
  isbn: "barcode",
  gtin: "barcode",
  author: "author",
  "author name": "author",
  language: "language",
  "book title": "title",
};

/**
 * Never guessed from the title: a wrong brand or origin is a false claim on the listing
 * ("Bone China" is a material, not a brand from China).
 */
const NEVER_FROM_TITLE = new Set([
  "brand",
  "country of origin",
  "country/region of manufacture",
  "country of manufacture",
  "mpn",
  "ean",
  "upc",
  "isbn",
  "model",
]);

/** Fields eBay accepts "Does not apply" for when the seller has nothing better. */
const DOES_NOT_APPLY = new Set(["mpn"]);

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

/** The listed value that best matches the product's title and description, if any matches clearly. */
export function matchValue(values: readonly string[], text: string): string | undefined {
  const exact = values.find((v) => v.trim().toLowerCase() === text.trim().toLowerCase());
  if (exact) return exact;
  const hay = ` ${words(text).join(" ")} `;
  let best: { v: string; score: number } | undefined;
  for (const v of values) {
    const ws = words(v);
    if (!ws.length) continue;
    const phrase = ` ${ws.join(" ")} `;
    let score = 0;
    if (hay.includes(phrase)) score = 10 + ws.length;
    else if (ws.every((w) => hay.includes(` ${w} `) || hay.includes(` ${w}s `))) score = 5 + ws.length;
    if (score > 0 && (!best || score > best.score)) best = { v, score };
  }
  return best?.v;
}

/**
 * The value Mastore will send for one requirement: the seller's saved answer for this channel,
 * else a shared detail, else a match from the title, else the shop default. Undefined means ask.
 */
export function resolveRequirement(
  req: Requirement,
  product: SharedDetails,
  saved: Readonly<Record<string, string>> = {},
): string | undefined {
  const explicit = saved[req.name]?.trim();
  if (explicit) return explicit;
  const key = NAME_TO_SHARED[req.name.trim().toLowerCase()];
  const shared = key ? product[key]?.trim() : undefined;
  if (shared) {
    if (!req.selectionOnly || !req.values?.length) return shared;
    const hit = matchValue(req.values, shared);
    if (hit) return hit;
  }
  // Title matching only for details the marketplace requires, and never for factual claims.
  if (req.required && req.values?.length && !NEVER_FROM_TITLE.has(req.name.trim().toLowerCase())) {
    const hit = matchValue(req.values, product.title);
    if (hit) return hit;
  }
  if (req.defaultValue) return req.defaultValue;
  if (DOES_NOT_APPLY.has(req.name.trim().toLowerCase())) return "Does not apply";
  return undefined;
}

export interface ResolvedRequirements {
  readonly values: Readonly<Record<string, string>>;
  /** Required fields Mastore could not fill. The seller is asked for exactly these. */
  readonly missing: readonly Requirement[];
}

export function resolveAll(
  reqs: readonly Requirement[],
  product: SharedDetails,
  saved: Readonly<Record<string, string>> = {},
): ResolvedRequirements {
  const values: Record<string, string> = {};
  const missing: Requirement[] = [];
  for (const r of reqs) {
    const v = resolveRequirement(r, product, saved);
    if (v !== undefined) values[r.name] = v;
    else if (r.required) missing.push(r);
  }
  return { values, missing };
}
