import { useSyncExternalStore } from "react";

/** The Products list's filters, as the web's: stock, and listed or not listed on one marketplace. */
export interface ProductFilters {
  stock: "in" | "low" | "out" | null;
  /** `on:<account id>` or `off:<account id>`. */
  market: string | null;
}

let filters: ProductFilters = { stock: null, market: null };
const listeners = new Set<() => void>();

/** The filter sheet sets them; the list reloads. */
export function setProductFilters(next: ProductFilters): void {
  filters = next;
  for (const l of listeners) l();
}

export function useProductFilters(): ProductFilters {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => filters,
  );
}

export const STOCK_LABEL = { in: "In stock", low: "Low stock", out: "Out of stock" } as const;
