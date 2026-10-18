"use client";

import { useEffect } from "react";
import { cleanSource } from "@/domain/attribution";

/**
 * Keeps the ?src= tag from an ad or bio link on every internal link of the page, so it reaches the
 * sign-up form however the visitor browses. Nothing is stored in the browser.
 */
export function SrcCarrier() {
  useEffect(() => {
    const src = cleanSource(new URL(window.location.href).searchParams.get("src"));
    if (!src) return;
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')) {
      const url = new URL(a.href);
      if (url.pathname.startsWith("/app") || url.searchParams.has("src")) continue;
      url.searchParams.set("src", src);
      a.href = url.pathname + url.search + url.hash;
    }
  }, []);
  return null;
}
