"use client";

import { useEffect, useState } from "react";

const inputClass =
  "w-full rounded-xl border border-concrete bg-white px-3 py-2 text-sm text-naval outline-none focus:border-structural";

/** Etsy's "when was it made" values, newest first, in plain words. */
const WHEN_MADE: [string, string][] = [
  ["made_to_order", "Made to order"],
  ["2020_2026", "2020 to 2026"],
  ["2010_2019", "2010 to 2019"],
  ["2007_2009", "2007 to 2009"],
  ["before_2007", "Before 2007"],
  ["2000_2006", "2000 to 2006 (vintage)"],
  ["1990s", "1990s (vintage)"],
  ["1980s", "1980s (vintage)"],
  ["1970s", "1970s (vintage)"],
  ["1960s", "1960s (vintage)"],
  ["1950s", "1950s (vintage)"],
  ["1940s", "1940s (vintage)"],
  ["1930s", "1930s (vintage)"],
  ["1920s", "1920s (vintage)"],
  ["1910s", "1910s (vintage)"],
  ["1900s", "1900s (vintage)"],
  ["1800s", "1800s (vintage)"],
  ["1700s", "1700s (vintage)"],
  ["before_1700", "Before 1700 (vintage)"],
];

export interface EtsyInitial {
  taxonomyId?: string;
  whoMade?: string;
  isSupply?: string;
  whenMade?: string;
}

/**
 * What Etsy needs to list an item, asked in plain words: a category found by searching, who made
 * it, whether it is a finished product or a supply, and when it was made. Etsy only allows
 * handmade items, vintage items (20+ years old) and craft supplies.
 */
export function EtsyFields({ initial = {} }: { initial?: EtsyInitial }) {
  const [taxonomyId, setTaxonomyId] = useState(initial.taxonomyId ?? "");
  const [path, setPath] = useState("");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: number; path: string }[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!initial.taxonomyId) return;
    fetch(`/api/etsy/categories?id=${encodeURIComponent(initial.taxonomyId)}`)
      .then((r) => r.json())
      .then((j: { results: { path: string }[] }) => setPath(j.results[0]?.path ?? `Category ${initial.taxonomyId}`))
      .catch(() => setPath(`Category ${initial.taxonomyId}`));
  }, [initial.taxonomyId]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      fetch(`/api/etsy/categories?q=${encodeURIComponent(q)}`)
        .then((r) => r.json())
        .then((j: { results: { id: number; path: string }[] }) => {
          setResults(j.results);
          setOpen(true);
        })
        .catch(() => setResults([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="grid grid-cols-1 gap-4 rounded-2xl border border-concrete bg-white/60 p-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <div className="text-sm font-semibold text-naval">Etsy</div>
        <p className="text-xs text-ink-muted">
          Only needed to publish on Etsy. Etsy accepts handmade items, vintage items over 20 years old, and craft
          supplies.
        </p>
      </div>
      <div className="relative flex flex-col gap-1 sm:col-span-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted" htmlFor="etsy_category_search">
          Etsy category
        </label>
        <input type="hidden" name="etsy_taxonomy_id" value={taxonomyId} />
        {taxonomyId ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-concrete bg-white px-3 py-2 text-sm">
            <span className="text-naval">{path || "Loading…"}</span>
            <button
              type="button"
              className="text-xs text-mineral underline"
              onClick={() => {
                setTaxonomyId("");
                setPath("");
              }}
            >
              Change
            </button>
          </div>
        ) : (
          <>
            <input
              id="etsy_category_search"
              className={inputClass}
              placeholder="Search, e.g. mug, earrings, fabric"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onFocus={() => results.length && setOpen(true)}
              autoComplete="off"
            />
            {open && results.length > 0 ? (
              <ul className="absolute top-full z-20 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-concrete bg-white shadow-lg">
                {results.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="w-full px-3 py-2 text-left text-sm hover:bg-bone"
                      onClick={() => {
                        setTaxonomyId(String(r.id));
                        setPath(r.path);
                        setOpen(false);
                        setQ("");
                      }}
                    >
                      {r.path}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted" htmlFor="etsy_who_made">
          Who made it?
        </label>
        <select id="etsy_who_made" name="etsy_who_made" defaultValue={initial.whoMade ?? ""} className={inputClass}>
          <option value="">Choose</option>
          <option value="i_did">I did</option>
          <option value="collective">A member of my shop</option>
          <option value="someone_else">Another company or person</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted" htmlFor="etsy_is_supply">
          What is it?
        </label>
        <select id="etsy_is_supply" name="etsy_is_supply" defaultValue={initial.isSupply ?? ""} className={inputClass}>
          <option value="">Choose</option>
          <option value="false">A finished product</option>
          <option value="true">A supply or tool to make things</option>
        </select>
      </div>
      <div className="flex flex-col gap-1 sm:col-span-2">
        <label className="text-xs font-semibold uppercase tracking-wider text-ink-muted" htmlFor="etsy_when_made">
          When was it made?
        </label>
        <select id="etsy_when_made" name="etsy_when_made" defaultValue={initial.whenMade ?? ""} className={inputClass}>
          <option value="">Choose</option>
          {WHEN_MADE.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
