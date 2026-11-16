"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { sourceOfVisit } from "@/domain/attribution";

/**
 * Where this visitor came from, worked out once on the page they landed on (the ?src= tag of an ad
 * or bio link, or failing that the site that linked here) and kept for as long as they browse. It
 * lives in this page's memory only: nothing is stored in the browser.
 */
let carried: string | null = null;

/**
 * Keeps the visitor's source in the address of every public page they move to, so it reaches the
 * sign-up form however they browse. Moving between pages here does not reload the site, so the
 * address is corrected after each move; rewriting the links themselves does not work, because the
 * site's own navigation ignores a link edited in the page.
 */
export function SrcCarrier() {
  const pathname = usePathname();
  const router = useRouter();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs again on every move to a new page.
  useEffect(() => {
    const here = new URL(window.location.href);
    // The first page decides: a later page's address never replaces where they really came from.
    carried ??= sourceOfVisit({ url: here.href, referrer: document.referrer });
    if (!carried || here.pathname.startsWith("/app") || here.searchParams.has("src")) return;
    here.searchParams.set("src", carried);
    // Asks the server for the page again with the tag, so the sign-up form is drawn carrying it.
    router.replace(here.pathname + here.search + here.hash, { scroll: false });
  }, [pathname, router]);
  return null;
}
