/**
 * "Is this the same item on two marketplaces?" for a seller's imported listings. Pure.
 *
 * A product here is one SKU with its listings. Two products are worth showing side by side when they
 * sit on different marketplace accounts and look like one item: the same barcode, or titles that say
 * the same thing. Titles that disagree on a number (UK 9 / UK 10, 350ml / 500ml) or a colour are never
 * suggested: those are variants, and merging them would sync the wrong stock.
 */

export interface MatchItem {
  readonly productId: string;
  /** The marketplace accounts this product is listed on. */
  readonly accountIds: readonly string[];
  readonly title: string;
  readonly barcode?: string | null;
  /** Products the seller has already said are different items. */
  readonly notSameAs?: readonly string[];
}

export type MatchReason = "barcode" | "title";

export interface MatchGroup {
  readonly productIds: readonly string[];
  readonly reason: MatchReason;
  /** 0 to 1. Groups at or above STRONG are pre-set to merge; below, to keep separate. */
  readonly score: number;
}

/** Below this, two titles are not shown as a possible match at all. */
export const POSSIBLE = 0.72;
/** At or above this (or the same barcode), the merge is pre-selected. */
export const STRONG = 0.88;

const STOP = new Set([
  "a",
  "an",
  "and",
  "the",
  "for",
  "with",
  "of",
  "in",
  "on",
  "to",
  "by",
  "uk",
  "free",
  "postage",
  "pp",
  "fast",
  "delivery",
  "brand",
  "genuine",
  "item",
  "listing",
]);

const COLOURS = new Set([
  "black",
  "white",
  "red",
  "blue",
  "green",
  "yellow",
  "pink",
  "purple",
  "orange",
  "brown",
  "grey",
  "gray",
  "silver",
  "gold",
  "beige",
  "navy",
  "cream",
  "khaki",
  "teal",
  "multi",
  "multicolour",
  "clear",
]);

const UNIT = "ml|l|litre|litres|cl|g|kg|mg|oz|lb|cm|mm|m|in|inch|inches|ft|pack|pk|pcs|pc|x|w|v|mah|gb|tb";

/** Lower case, "&" as "and", units joined to their numbers ("350 ml" → "350ml"), punctuation dropped. */
export function normaliseTitle(title: string): string[] {
  const s = title
    .toLowerCase()
    .replace(/\bp\s*[&+]\s*p\b/g, " ")
    .replace(/&/g, " and ")
    .replace(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT})\\b`, "g"), "$1$2")
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ");
  return s.split(/\s+/).filter((t) => t && !STOP.has(t));
}

function numbers(tokens: readonly string[]): Set<string> {
  return new Set(tokens.filter((t) => /\d/.test(t)));
}

function colours(tokens: readonly string[]): Set<string> {
  return new Set(tokens.filter((t) => COLOURS.has(t)).map((t) => (t === "gray" ? "grey" : t)));
}

function differ(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const x of a) if (!b.has(x)) return true;
  for (const x of b) if (!a.has(x)) return true;
  return false;
}

function dice<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<T, number>();
  for (const x of a) counts.set(x, (counts.get(x) ?? 0) + 1);
  let shared = 0;
  for (const x of b) {
    const n = counts.get(x) ?? 0;
    if (n > 0) {
      shared++;
      counts.set(x, n - 1);
    }
  }
  return (2 * shared) / (a.length + b.length);
}

function bigrams(s: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
  return out;
}

/** How alike two titles are, 0 to 1. Disagreeing numbers or colours score 0. */
export function titleSimilarity(a: string, b: string): number {
  const ta = normaliseTitle(a);
  const tb = normaliseTitle(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  if (differ(numbers(ta), numbers(tb)) || differ(colours(ta), colours(tb))) return 0;
  const words = dice([...new Set(ta)], [...new Set(tb)]);
  // Character pairs forgive typos and plurals ("mug" / "mugs") that whole words miss.
  const chars = dice(bigrams([...new Set(ta)].sort().join(" ")), bigrams([...new Set(tb)].sort().join(" ")));
  return Math.max(words, chars * 0.95);
}

function cleanBarcode(b: string | null | undefined): string | null {
  const d = (b ?? "").replace(/\D/g, "");
  if (d.length < 8) return null;
  // EAN-13 with a leading 0 is the same item as its UPC-A.
  return d.length === 13 && d.startsWith("0") ? d.slice(1) : d;
}

/**
 * Groups of products that look like one item across marketplaces. Each product appears in at most
 * one group, and a group never holds two products on the same account. Strongest pairs win.
 */
export function suggestMatches(items: readonly MatchItem[]): MatchGroup[] {
  const pairs: { a: number; b: number; score: number; reason: MatchReason }[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const x = items[i] as MatchItem;
      const y = items[j] as MatchItem;
      if (x.accountIds.some((id) => y.accountIds.includes(id))) continue;
      if (x.notSameAs?.includes(y.productId) || y.notSameAs?.includes(x.productId)) continue;
      const bx = cleanBarcode(x.barcode);
      const by = cleanBarcode(y.barcode);
      if (bx && by) {
        if (bx === by) pairs.push({ a: i, b: j, score: 1, reason: "barcode" });
        continue; // different barcodes: different items, whatever the titles say
      }
      const score = titleSimilarity(x.title, y.title);
      if (score >= POSSIBLE) pairs.push({ a: i, b: j, score, reason: "title" });
    }
  }
  pairs.sort((p, q) => q.score - p.score);

  const groupOf = new Map<number, number>();
  const groups: { members: number[]; accounts: Set<string>; score: number; reason: MatchReason }[] = [];
  for (const p of pairs) {
    const ga = groupOf.get(p.a);
    const gb = groupOf.get(p.b);
    if (ga !== undefined && gb !== undefined) continue;
    if (ga === undefined && gb === undefined) {
      const accounts = new Set([...(items[p.a]?.accountIds ?? []), ...(items[p.b]?.accountIds ?? [])]);
      groups.push({ members: [p.a, p.b], accounts, score: p.score, reason: p.reason });
      groupOf.set(p.a, groups.length - 1);
      groupOf.set(p.b, groups.length - 1);
      continue;
    }
    // Join a third marketplace's listing to an existing group, if its account is not there yet.
    const gi = (ga ?? gb) as number;
    const newcomer = ga === undefined ? p.a : p.b;
    const g = groups[gi];
    const acc = items[newcomer]?.accountIds ?? [];
    if (!g || acc.some((id) => g.accounts.has(id))) continue;
    g.members.push(newcomer);
    for (const id of acc) g.accounts.add(id);
    g.score = Math.min(g.score, p.score);
    if (p.reason === "title") g.reason = "title";
    groupOf.set(newcomer, gi);
  }
  return groups
    .map((g) => ({
      productIds: g.members.map((i) => (items[i] as MatchItem).productId),
      reason: g.reason,
      score: Math.round(g.score * 100) / 100,
    }))
    .sort((x, y) => y.score - x.score);
}
