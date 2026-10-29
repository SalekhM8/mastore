import { z } from "zod";
import type { Requirement } from "@/domain/catalogue/requirements";
import type { PushResult } from "@/domain/channels/types";
import type { CategoryOption } from "../contract";
import { type TikTokConfig, V } from "./config";
import { call, unwrap } from "./http";
import type { Shop } from "./products";

/**
 * TikTok Shop categories (shop-specific tree, v1 categories): a recommendation from the product
 * title, a searchable tree, and the product attributes a category requires. Field names follow
 * the 202309 API as modelled by the SKIT TikTokGlobalShop SDK.
 */

const Recommend = z.object({
  leaf_category_id: z.string().optional(),
  categories: z.array(z.object({ id: z.string(), name: z.string(), level: z.number().optional() })).default([]),
});
const Tree = z.object({
  categories: z
    .array(
      z.object({
        id: z.string(),
        parent_id: z.string().optional(),
        local_name: z.string(),
        is_leaf: z.boolean().optional(),
      }),
    )
    .default([]),
});
const Attributes = z.object({
  attributes: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        type: z.string().optional(),
        // TikTok's response spells it "is_requried" (seen live 29 Oct 2026); the correct spelling is
        // read too in case they fix it.
        is_requried: z.boolean().optional(),
        is_required: z.boolean().optional(),
        is_customizable: z.boolean().optional(),
        values: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
      }),
    )
    .default([]),
});

export type TikTokAttribute = z.infer<typeof Attributes>["attributes"][number];

export async function recommend(
  cfg: TikTokConfig,
  shop: Shop,
  title: string,
  description?: string,
): Promise<PushResult<CategoryOption[]>> {
  const res = await call(cfg, {
    method: "POST",
    path: `/product/${V}/categories/recommend`,
    token: shop.token,
    shopCipher: shop.cipher,
    json: {
      product_title: title.slice(0, 255),
      ...(description ? { description: description.slice(0, 2000) } : {}),
      category_version: "v1",
    },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "category recommendation");
  if (data.kind !== "ok") return data;
  const p = Recommend.safeParse(data.value);
  if (!p.success || !p.data.leaf_category_id) return { kind: "ok", value: [] };
  const path = [...p.data.categories].sort((a, b) => (a.level ?? 0) - (b.level ?? 0)).map((c) => c.name);
  return { kind: "ok", value: [{ id: p.data.leaf_category_id, name: path.join(" › ") || p.data.leaf_category_id }] };
}

const treeCache = new Map<string, { at: number; leaves: CategoryOption[] }>();

async function leaves(cfg: TikTokConfig, shop: Shop): Promise<PushResult<CategoryOption[]>> {
  const hit = treeCache.get(shop.cipher);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return { kind: "ok", value: hit.leaves };
  const res = await call(cfg, {
    method: "GET",
    path: `/product/${V}/categories`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: { category_version: "v1" },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "category list");
  if (data.kind !== "ok") return data;
  const p = Tree.safeParse(data.value);
  if (!p.success) return { kind: "ok", value: [] };
  const byId = new Map(p.data.categories.map((c) => [c.id, c]));
  const pathOf = (id: string): string[] => {
    const out: string[] = [];
    let c = byId.get(id);
    for (let guard = 0; c && guard < 10; guard++) {
      out.unshift(c.local_name);
      c = c.parent_id && c.parent_id !== "0" ? byId.get(c.parent_id) : undefined;
    }
    return out;
  };
  const list = p.data.categories.filter((c) => c.is_leaf).map((c) => ({ id: c.id, name: pathOf(c.id).join(" › ") }));
  treeCache.set(shop.cipher, { at: Date.now(), leaves: list });
  return { kind: "ok", value: list };
}

export async function search(cfg: TikTokConfig, shop: Shop, query: string): Promise<PushResult<CategoryOption[]>> {
  const all = await leaves(cfg, shop);
  if (all.kind !== "ok") return all;
  const ws = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  if (!ws.length) return { kind: "ok", value: [] };
  return {
    kind: "ok",
    value: all.value
      .filter((c) => ws.every((w) => c.name.toLowerCase().includes(w)))
      .sort((a, b) => a.name.length - b.name.length)
      .slice(0, 20),
  };
}

/**
 * Categories from the product's own words, for when TikTok's recommender has nothing (a short or
 * vague title). A word that names a whole section ("Books, Magazines & Audio › Books") ranks above
 * one that only qualifies a leaf; pre-owned sections go last for a new item.
 */
/** Words that describe quantity or packaging, never what the item is ("Mugs - Set of 2" is mugs). */
const GENERIC = new Set([
  "set",
  "pack",
  "pair",
  "piece",
  "pcs",
  "lot",
  "bundle",
  "kit",
  "gift",
  "new",
  "used",
  "vintage",
  "the",
  "and",
  "for",
  "with",
  "uk",
  "size",
  "free",
  "postage",
  "fast",
  "delivery",
  "genuine",
  "brand",
  "item",
  "one",
  "two",
]);

function words(t: string): string[] {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .map((w) => (w.endsWith("s") && w.length > 3 ? w.slice(0, -1) : w))
    .filter((w) => !GENERIC.has(w));
}

/**
 * Categories whose own name (the last part of the path) says what the item is, best first. Pure.
 * Only one clear winner is marked confident; a tie (eight kinds of "Books") is left to the seller.
 * Pre-owned sections go last for a new item.
 */
export function rankByWords(
  leaves: readonly CategoryOption[],
  text: string,
  condition?: string,
  limit = 8,
): CategoryOption[] {
  const ws = [...new Set(words(text))];
  if (!ws.length) return [];
  const isNew = (condition ?? "").startsWith("new");
  const scored = leaves
    .map((c) => {
      const segs = c.name.split("›").map((x) => words(x));
      const leaf = segs.at(-1) ?? [];
      const leafHits = ws.filter((w) => leaf.includes(w)).length;
      const sectionHits = segs.slice(0, -1).filter((seg) => seg.some((w) => ws.includes(w))).length;
      const preOwned = /pre-owned|second ?hand/i.test(c.name);
      return { c, leafHits, score: leafHits * 10 + (sectionHits > 0 ? 3 : 0) - (preOwned && isNew ? 20 : 0) };
    })
    .filter((x) => x.leafHits > 0 && x.score > 0)
    .sort((a, b) => b.score - a.score || a.c.name.length - b.c.name.length);
  const top = scored[0];
  const clear = top !== undefined && (scored[1] === undefined || scored[1].score < top.score);
  return scored.slice(0, limit).map((x, i) => ({ ...x.c, confident: i === 0 && clear }));
}

export async function suggestFromWords(
  cfg: TikTokConfig,
  shop: Shop,
  text: string,
  condition?: string,
  limit = 8,
): Promise<PushResult<CategoryOption[]>> {
  const all = await leaves(cfg, shop);
  if (all.kind !== "ok") return all;
  return { kind: "ok", value: rankByWords(all.value, text, condition, limit) };
}

const attrCache = new Map<string, { at: number; attrs: TikTokAttribute[] }>();

export async function attributes(
  cfg: TikTokConfig,
  shop: Shop,
  categoryId: string,
): Promise<PushResult<TikTokAttribute[]>> {
  const key = `${shop.cipher}:${categoryId}`;
  const hit = attrCache.get(key);
  if (hit && Date.now() - hit.at < 12 * 3600_000) return { kind: "ok", value: hit.attrs };
  const res = await call(cfg, {
    method: "GET",
    path: `/product/${V}/categories/${encodeURIComponent(categoryId)}/attributes`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: { category_version: "v1" },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "category attributes");
  if (data.kind !== "ok") return data;
  const p = Attributes.safeParse(data.value);
  const attrs = p.success ? p.data.attributes.filter((a) => (a.type ?? "PRODUCT_PROPERTY") === "PRODUCT_PROPERTY") : [];
  attrCache.set(key, { at: Date.now(), attrs });
  return { kind: "ok", value: attrs };
}

/** TikTok attributes as requirements, keyed "attr:<name>" so they never clash with other questions. */
export function toRequirements(attrs: readonly TikTokAttribute[]): Requirement[] {
  return attrs.map((a) => ({
    name: a.name,
    required: a.is_required === true || a.is_requried === true,
    selectionOnly: a.is_customizable === false && (a.values?.length ?? 0) > 0,
    values: (a.values ?? []).map((v) => v.name),
  }));
}

/** Request body attributes from the planner's chosen values: listed values by id, custom ones by name. */
export function productAttributes(
  attrs: readonly TikTokAttribute[],
  chosen: Readonly<Record<string, string>>,
): { id: string; values: ({ id: string } | { name: string })[] }[] {
  const out: { id: string; values: ({ id: string } | { name: string })[] }[] = [];
  for (const a of attrs) {
    const v = chosen[a.name];
    if (!v) continue;
    const listed = a.values?.find((x) => x.name.toLowerCase() === v.toLowerCase());
    if (listed) out.push({ id: a.id, values: [{ id: listed.id }] });
    else if (a.is_customizable !== false) out.push({ id: a.id, values: [{ name: v }] });
  }
  return out;
}
