import { useCallback, useSyncExternalStore } from "react";

/**
 * What an action did, carried back to the screen it was about: a sheet closes and the product shows
 * "Stock set to 7. 2 marketplace updates sent." Held for the screen's key until replaced or cleared.
 */
type Flash = { kind: "ok" | "error"; text: string };

const flashes = new Map<string, Flash>();
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function setFlash(key: string, flash: Flash | null): void {
  if (flash) flashes.set(key, flash);
  else flashes.delete(key);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The screen's current message, and a way to clear it. */
export function useFlash(key: string): [Flash | null, () => void] {
  const flash = useSyncExternalStore(subscribe, () => flashes.get(key) ?? null);
  const clear = useCallback(() => setFlash(key, null), [key]);
  return [flash, clear];
}
