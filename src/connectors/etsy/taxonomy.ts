import type { PushResult } from "@/domain/channels/types";
import type { CategoryOption } from "../contract";
import type { EtsyConfig } from "./config";

/**
 * Etsy's seller category tree, flattened to leaf categories with their full path. Etsy has no
 * suggestion service, so categories are matched against the product's words. Public data, cached
 * for a day per instance.
 */

interface Node {
  id: number;
  name: string;
  children?: Node[];
}
let cache: { at: number; leaves: CategoryOption[] } | null = null;

async function leaves(cfg: EtsyConfig): Promise<PushResult<CategoryOption[]>> {
  if (cache && Date.now() - cache.at < 24 * 3600_000) return { kind: "ok", value: cache.leaves };
  const key = cfg.sharedSecret ? `${cfg.keystring}:${cfg.sharedSecret}` : cfg.keystring;
  let res: Response;
  try {
    res = await (cfg.fetch ?? fetch)("https://api.etsy.com/v3/application/seller-taxonomy/nodes", {
      headers: { "x-api-key": key, Accept: "application/json" },
    });
  } catch {
    return { kind: "retryable", message: "Etsy categories unavailable" };
  }
  if (!res.ok) return { kind: "retryable", message: `Etsy categories returned ${res.status}` };
  const json = (await res.json()) as { results: Node[] };
  const out: CategoryOption[] = [];
  const walk = (n: Node, trail: string[]) => {
    const path = [...trail, n.name];
    if (!n.children?.length) out.push({ id: String(n.id), name: path.join(" › ") });
    for (const c of n.children ?? []) walk(c, path);
  };
  for (const n of json.results) walk(n, []);
  cache = { at: Date.now(), leaves: out };
  return { kind: "ok", value: out };
}

const STOP = new Set(["the", "and", "for", "with", "set", "of", "new", "a", "an", "in", "uk", "size", "pack"]);

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.endsWith("s") && w.length > 3 ? w.slice(0, -1) : w));
}

/** Leaf categories ranked by how many product words appear in the category name, then its path. */
export async function match(cfg: EtsyConfig, text: string, limit = 10): Promise<PushResult<CategoryOption[]>> {
  const all = await leaves(cfg);
  if (all.kind !== "ok") return all;
  const ws = tokens(text);
  if (!ws.length) return { kind: "ok", value: [] };
  const scored = all.value
    .map((c) => {
      const leaf = tokens(c.name.slice(c.name.lastIndexOf("›") + 1));
      const path = tokens(c.name);
      const leafHits = ws.filter((w) => leaf.includes(w)).length;
      const pathHits = ws.filter((w) => path.includes(w)).length;
      // A category whose whole name is in the title ("Mugs") beats a partial one ("Fine Art Ceramics").
      const leafCovered = leaf.length > 0 && leaf.every((w) => ws.includes(w));
      // A product word that is a whole department or section ("Books, Movies & Music › Books") is what the
      // item is; one that only qualifies a leaf ("Weddings › … › Guest Books") usually is not.
      const segments = c.name.split("›").map((x) => tokens(x));
      const sectionHits = segments.slice(0, -1).filter((seg) => seg.some((w) => ws.includes(w))).length;
      return { c, score: leafHits * 10 + (leafCovered ? 25 : 0) + pathHits + (sectionHits > 0 ? 6 : 0) };
    })
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score || a.c.name.length - b.c.name.length);
  return { kind: "ok", value: scored.slice(0, limit).map((x) => x.c) };
}
