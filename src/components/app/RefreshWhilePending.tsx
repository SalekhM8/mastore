"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the page every few seconds while a channel job is still running, for up to a minute. */
export function RefreshWhilePending({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let ticks = 0;
    const t = setInterval(() => {
      ticks += 1;
      router.refresh();
      if (ticks >= 20) clearInterval(t);
    }, 3000);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}
