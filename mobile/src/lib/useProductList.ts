import type { ProductRow, ProductsResponse } from "@contract/app-v1";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api";
import { readCache, saveCache } from "./cache";
import { useLiveVersion } from "./live";
import type { ProductFilters } from "./productFilters";
import { useMe } from "./session";
import { offlineAt } from "./useScreen";

const BATCH = 50;
/** The server's most per call: a reload brings back up to this many of the rows already loaded. */
const MAX_RELOAD = 200;

type Meta = Omit<ProductsResponse, "items" | "next">;

export type ProductListState =
  | { status: "loading" }
  | { status: "error"; error: ApiError }
  | {
      status: "ready";
      items: ProductRow[];
      meta: Meta;
      next: number | null;
      refreshing: boolean;
      loadingMore: boolean;
      /** A reload or the next batch failed; what is on screen stays. */
      error: ApiError | null;
    };

function query(q: string, f: ProductFilters, offset: number, limit: number): string {
  const p = new URLSearchParams();
  if (q.trim()) p.set("q", q.trim());
  if (f.stock) p.set("stock", f.stock);
  if (f.market) p.set("market", f.market);
  if (offset) p.set("offset", String(offset));
  p.set("limit", String(limit));
  return `products?${p}`;
}

/**
 * The Products list's data (docs/mobile-app.md: search, filters, infinite scroll). Like useScreen, it
 * reloads when it comes back into view, when something changes live, and on pull to refresh; a
 * reload asks again for everything already loaded (up to 200), so the list doesn't jump back to the
 * top. A new search or filter starts again from the first batch.
 */
export function useProductList(q: string, filters: ProductFilters) {
  const me = useMe();
  const version = useLiveVersion();
  const [state, setState] = useState<ProductListState>({ status: "loading" });
  const generation = useRef(0);
  const focused = useRef(false);
  const loaded = useRef(0);
  const seenVersion = useRef(version);
  const key = query(q, filters, 0, BATCH);

  const reload = useCallback(
    async (mode: "fresh" | "quiet" | "pull") => {
      const gen = ++generation.current;
      if (mode === "fresh") {
        loaded.current = 0;
        setState({ status: "loading" });
      }
      if (mode === "pull") setState((s) => (s.status === "ready" ? { ...s, refreshing: true } : s));
      const limit = Math.min(MAX_RELOAD, Math.max(BATCH, loaded.current));
      try {
        const r = await api<ProductsResponse>(query(q, filters, 0, limit));
        if (gen !== generation.current) return;
        loaded.current = r.items.length;
        const { items, next, ...meta } = r;
        setState({ status: "ready", items, meta, next, refreshing: false, loadingMore: false, error: null });
        // The plain list (no search or filter) is what is shown offline.
        if (!q.trim() && !filters.stock && !filters.market) saveCache(me.workspace.id, "products", r);
      } catch (e) {
        if (gen !== generation.current) return;
        const error = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load this just now.");
        setState((s) => {
          if (s.status === "ready") return { ...s, refreshing: false, error };
          const cached =
            error.code === "offline" || error.code === "no_session"
              ? readCache<ProductsResponse>(me.workspace.id, "products")
              : null;
          if (!cached) return { status: "error", error };
          const { items, ...meta } = cached.data;
          // Read-only: no more batches while offline.
          return {
            status: "ready",
            items,
            meta,
            next: null,
            refreshing: false,
            loadingMore: false,
            error: offlineAt(cached.at),
          };
        });
      }
    },
    [q, filters, me.workspace.id],
  );

  // Read in loadMore, so two end-of-list calls in a row can't both start the same batch.
  const current = useRef(state);
  current.current = state;
  const busyMore = useRef(false);

  const loadMore = useCallback(async () => {
    const s = current.current;
    if (s.status !== "ready" || s.next === null || s.refreshing || busyMore.current) return;
    busyMore.current = true;
    // A reload started meanwhile wins: this batch is then dropped (generation).
    const gen = generation.current;
    setState({ ...s, loadingMore: true });
    try {
      const r = await api<ProductsResponse>(query(q, filters, s.next, BATCH));
      if (gen !== generation.current) return;
      setState((cur) => {
        if (cur.status !== "ready") return cur;
        // Rows can move between batches when something changes meanwhile: never show one twice.
        const seen = new Set(cur.items.map((i) => i.id));
        const items = [...cur.items, ...r.items.filter((i) => !seen.has(i.id))];
        loaded.current = items.length;
        const { items: _items, next, ...meta } = r;
        // An empty batch past the end (products removed meanwhile) carries no count: keep the one shown.
        return { ...cur, items, meta: r.items.length ? meta : cur.meta, next, loadingMore: false, error: null };
      });
    } catch (e) {
      if (gen !== generation.current) return;
      const error = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load more just now.");
      setState((cur) => (cur.status === "ready" ? { ...cur, loadingMore: false, error } : cur));
    } finally {
      busyMore.current = false;
    }
  }, [q, filters]);

  // A new search, filter or workspace: start again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key and workspace are the reasons to reload
  useEffect(() => {
    void reload("fresh");
  }, [key, me.workspace.id]);

  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    if (focused.current) void reload("quiet");
  }, [version, reload]);

  // The latest reload, so a new search doesn't re-run the focus effect and load twice.
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (first.current) first.current = false;
      else void reloadRef.current("quiet");
      return () => {
        focused.current = false;
      };
    }, []),
  );

  return { state, refresh: () => reload("pull"), loadMore };
}
