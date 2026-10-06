"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Keeps every app page current without reloading: asks /api/live every few seconds while the tab
 * is visible, and re-renders the page when something changed (a sale, an edit on a marketplace,
 * a push finishing).
 */
export function LiveRefresh({ intervalMs = 3000 }: { intervalMs?: number }) {
  const router = useRouter();
  const last = useRef<string | null>(null);
  useEffect(() => {
    let stopped = false;
    async function tick() {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/live", { cache: "no-store" });
        if (!res.ok) return;
        const { marker } = (await res.json()) as { marker: string };
        if (last.current !== null && marker !== last.current && !stopped) router.refresh();
        last.current = marker;
      } catch {
        // offline or signed out; try again next tick
      }
    }
    tick();
    const t = setInterval(tick, intervalMs);
    const onVisible = () => tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs, router]);
  return null;
}
