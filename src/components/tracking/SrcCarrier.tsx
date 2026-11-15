"use client";

import { useEffect } from "react";
import { sourceOfVisit } from "@/domain/attribution";

/**
 * Works out where the visitor came from (the ?src= tag of an ad or bio link, or failing that the site
 * that linked here) and keeps it on every internal link of the page, so it reaches the sign-up form
 * however they browse. Nothing is stored in the browser.
 */
export function SrcCarrier() {
  useEffect(() => {
    const src = sourceOfVisit({ url: window.location.href, referrer: document.referrer });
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
