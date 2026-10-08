import { z } from "zod";
import type { Requirement } from "@/domain/catalogue/requirements";
import type { PushResult } from "@/domain/channels/types";
import type { CategoryOption } from "../contract";
import { appToken } from "./auth";
import type { EbayConfig } from "./config";
import { apiUrl, classifyRest, exchange, restHeaders } from "./http";

/**
 * eBay Taxonomy API (UK tree): category suggestions from a product title, category search, and the
 * item specifics ("aspects") a category requires. Application token only; no seller data.
 */

const UK_TREE = "3";
let app: { token: string; expiresAt: number } | null = null;

async function token(cfg: EbayConfig): Promise<PushResult<string>> {
  if (app && app.expiresAt - 60_000 > Date.now()) return { kind: "ok", value: app.token };
  const r = await appToken(cfg);
  if (r.kind !== "ok") return r;
  app = { token: r.value.token, expiresAt: Date.parse(r.value.expiresAt) };
  return { kind: "ok", value: app.token };
}

const Suggestions = z.object({
  categorySuggestions: z
    .array(
      z.object({
        category: z.object({ categoryId: z.string(), categoryName: z.string() }),
        categoryTreeNodeAncestors: z.array(z.object({ categoryName: z.string() })).optional(),
      }),
    )
    .default([]),
});

const Aspects = z.object({
  aspects: z
    .array(
      z.object({
        localizedAspectName: z.string(),
        aspectConstraint: z.object({
          aspectRequired: z.boolean().optional(),
          aspectMode: z.string().optional(),
          aspectUsage: z.string().optional(),
        }),
        aspectValues: z.array(z.object({ localizedValue: z.string() })).optional(),
      }),
    )
    .default([]),
});

/** Categories eBay suggests for some text, most likely first, with their full path. */
export async function suggest(cfg: EbayConfig, text: string): Promise<PushResult<CategoryOption[]>> {
  const q = text.trim().slice(0, 350);
  if (!q) return { kind: "ok", value: [] };
  const t = await token(cfg);
  if (t.kind !== "ok") return t;
  const res = await exchange(
    cfg,
    apiUrl(cfg, `/commerce/taxonomy/v1/category_tree/${UK_TREE}/get_category_suggestions?q=${encodeURIComponent(q)}`),
    { method: "GET", headers: restHeaders(t.value) },
  );
  if (res.kind !== "ok") return res;
  if (res.value.status === 204) return { kind: "ok", value: [] };
  if (res.value.status < 200 || res.value.status >= 300) return classifyRest(res.value, "category suggestion");
  const parsed = Suggestions.safeParse(res.value.json);
  if (!parsed.success) return { kind: "ok", value: [] };
  return {
    kind: "ok",
    value: parsed.data.categorySuggestions.slice(0, 10).map((s) => ({
      id: s.category.categoryId,
      name: [...(s.categoryTreeNodeAncestors ?? []).map((a) => a.categoryName).reverse(), s.category.categoryName].join(
        " › ",
      ),
    })),
  };
}

const aspectCache = new Map<string, { at: number; reqs: Requirement[] }>();

/** Item specifics a category asks for: required ones, plus recommended ones Mastore can fill. Cached 12 hours. */
export async function requirements(cfg: EbayConfig, categoryId: string): Promise<PushResult<Requirement[]>> {
  const hit = aspectCache.get(categoryId);
  if (hit && Date.now() - hit.at < 12 * 3600_000) return { kind: "ok", value: hit.reqs };
  const t = await token(cfg);
  if (t.kind !== "ok") return t;
  const res = await exchange(
    cfg,
    apiUrl(
      cfg,
      `/commerce/taxonomy/v1/category_tree/${UK_TREE}/get_item_aspects_for_category?category_id=${encodeURIComponent(categoryId)}`,
    ),
    { method: "GET", headers: restHeaders(t.value) },
  );
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classifyRest(res.value, "item specifics lookup");
  const parsed = Aspects.safeParse(res.value.json);
  if (!parsed.success) return { kind: "ok", value: [] };
  const reqs: Requirement[] = parsed.data.aspects
    .filter((a) => a.aspectConstraint.aspectRequired || a.aspectConstraint.aspectUsage === "RECOMMENDED")
    .map((a) => ({
      name: a.localizedAspectName,
      required: a.aspectConstraint.aspectRequired === true,
      selectionOnly: a.aspectConstraint.aspectMode === "SELECTION_ONLY",
      values: (a.aspectValues ?? []).map((v) => v.localizedValue),
    }));
  aspectCache.set(categoryId, { at: Date.now(), reqs });
  return { kind: "ok", value: reqs };
}
