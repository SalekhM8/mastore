import type { NextRequest } from "next/server";
import { env } from "@/lib/env";
import { currentUser } from "@/lib/supabase/server";

/**
 * Etsy's seller category tree, flattened to leaf categories with their full path, for the
 * category picker. Public Etsy data, fetched with the app key and cached for a day per instance.
 * ?q=mug searches; ?id=1062 resolves one id to its path.
 */

interface Node {
  id: number;
  name: string;
  children?: Node[];
}
let cache: { at: number; leaves: { id: number; path: string }[] } | null = null;

async function leaves(): Promise<{ id: number; path: string }[]> {
  if (cache && Date.now() - cache.at < 24 * 3600_000) return cache.leaves;
  const e = env();
  const res = await fetch("https://api.etsy.com/v3/application/seller-taxonomy/nodes", {
    headers: { "x-api-key": `${e.ETSY_KEYSTRING}:${e.ETSY_SHARED_SECRET}` },
  });
  if (!res.ok) throw new Error(`etsy taxonomy ${res.status}`);
  const json = (await res.json()) as { results: Node[] };
  const out: { id: number; path: string }[] = [];
  const walk = (n: Node, trail: string[]) => {
    const path = [...trail, n.name];
    if (!n.children?.length) out.push({ id: n.id, path: path.join(" › ") });
    for (const c of n.children ?? []) walk(c, path);
  };
  for (const n of json.results) walk(n, []);
  cache = { at: Date.now(), leaves: out };
  return out;
}

export async function GET(request: NextRequest): Promise<Response> {
  if (!(await currentUser())) return new Response("sign in", { status: 401 });
  const sp = request.nextUrl.searchParams;
  let all: { id: number; path: string }[];
  try {
    all = await leaves();
  } catch {
    return Response.json({ results: [], error: "Etsy categories are unavailable right now." }, { status: 502 });
  }
  const id = Number(sp.get("id"));
  if (id) return Response.json({ results: all.filter((l) => l.id === id) });
  const words = (sp.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return Response.json({ results: [] });
  const results = all
    .filter((l) => words.every((w) => l.path.toLowerCase().includes(w)))
    .sort((a, b) => {
      const last = (p: string) => p.slice(p.lastIndexOf("›") + 1).toLowerCase();
      const aHit = words.some((w) => last(a.path).includes(w)) ? 0 : 1;
      const bHit = words.some((w) => last(b.path).includes(w)) ? 0 : 1;
      return aHit - bHit || a.path.length - b.path.length;
    })
    .slice(0, 20);
  return Response.json({ results }, { headers: { "Cache-Control": "private, max-age=3600" } });
}
