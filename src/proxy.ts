import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";
import { SUPABASE_JWKS } from "@/lib/supabase/jwks";

/**
 * Refreshes the Supabase session on every app request and sends signed-out visitors to /login.
 * Webhooks and Inngest are excluded by the matcher: they are protected by signatures, not sessions.
 * The phone app's API is excluded too: it authenticates every call by bearer token, never cookies.
 * See docs/security-and-compliance.md section 7.
 */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
          for (const [k, v] of Object.entries(headers ?? {})) response.headers.set(k, v);
        },
      },
    },
  );

  // Validates the token (signature check, or a server round-trip for symmetric keys) and refreshes it if needed.
  const { data } = await supabase.auth.getClaims(undefined, { jwks: SUPABASE_JWKS });
  const signedIn = Boolean(data?.claims);
  const path = request.nextUrl.pathname;

  // Marketplace callbacks pass through: an app-store install (TikTok Shop) arrives before the seller
  // has a Mastore session, and the route itself decides what a signed-out visitor sees.
  const callback = /^\/connect\/[a-z]+\/callback$/.test(path);
  // The phone app's connect start carries a signed ticket instead of a web session; the route checks it.
  const appStart = /^\/connect\/[a-z]+\/start$/.test(path) && request.nextUrl.searchParams.has("ticket");
  if (
    !signedIn &&
    !callback &&
    !appStart &&
    (path.startsWith("/app") || path.startsWith("/connect") || path.startsWith("/account"))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    // The query matters: an install started from Amazon's app store carries its state in it.
    url.search = "";
    url.searchParams.set("next", path + request.nextUrl.search);
    return NextResponse.redirect(url);
  }
  if (signedIn && (path === "/login" || path === "/signup")) {
    const url = request.nextUrl.clone();
    url.pathname = "/app";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: [
    "/((?!api/webhooks|api/inngest|api/mcp|api/app/|oauth/token|oauth/register|\\.well-known|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
