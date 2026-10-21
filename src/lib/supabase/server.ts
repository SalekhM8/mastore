import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type { Database } from "@/db/types.gen";
import { SUPABASE_JWKS } from "./jwks";

/**
 * Supabase client for Server Components, Server Actions and Route Handlers. Runs as the
 * signed-in user, so RLS applies to everything it reads. Never use the service role here.
 */
export async function supabaseServer() {
  const cookieStore = await cookies();
  // PERF-TRACE (temporary): times each REST call, tagged with Vercel's request id. No query values.
  const rid = (await headers()).get("x-vercel-id") ?? "local";
  const timedFetch: typeof fetch = async (input, init) => {
    const t0 = performance.now();
    const res = await fetch(input, init);
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    console.log(
      JSON.stringify({
        perf: "rest",
        rid,
        path: u.pathname,
        method: init?.method ?? "GET",
        ms: Math.round(performance.now() - t0),
      }),
    );
    return res;
  };
  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      global: { fetch: timedFetch },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
          } catch {
            // Called from a Server Component: cookies are refreshed by the proxy instead.
          }
        },
      },
    },
  );
}

export interface SessionUser {
  id: string;
  email: string | null;
}

/**
 * The verified user for this request, or null. The access token's signature is checked locally
 * against Supabase's published ES256 key (cached), so this costs no round trip to the Auth server.
 * Deduplicated per request: the layout and the page both call it and pay once.
 */
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.getClaims(undefined, { jwks: SUPABASE_JWKS });
  if (error || !data?.claims?.sub) return null;
  const email = data.claims.email;
  return { id: data.claims.sub, email: typeof email === "string" ? email : null };
});
