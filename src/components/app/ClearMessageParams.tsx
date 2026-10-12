"use client";

import { useEffect } from "react";

/**
 * A one-off `?notice=` or `?error=` banner is shown once. Removing the params from the address
 * means a reload shows the page as it is now, not the message from the last redirect.
 */
export function ClearMessageParams() {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("notice") && !url.searchParams.has("error")) return;
    url.searchParams.delete("notice");
    url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  }, []);
  return null;
}
