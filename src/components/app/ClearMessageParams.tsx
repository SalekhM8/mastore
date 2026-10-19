"use client";

import { useEffect } from "react";

const ONE_OFF = ["notice", "error", "welcome", "done", "changed", "saved", "keep", "r"] as const;

/**
 * A one-off `?notice=`, `?error=` or arrival flag is shown once. Removing the params from the address
 * means a reload shows the page as it is now, not the message from the last redirect.
 */
export function ClearMessageParams() {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!ONE_OFF.some((k) => url.searchParams.has(k))) return;
    for (const k of ONE_OFF) url.searchParams.delete(k);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  return null;
}
