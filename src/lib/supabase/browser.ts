"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@/db/types.gen";

let client: ReturnType<typeof createBrowserClient<Database>> | undefined;

/** The signed-in user's Supabase client in the browser. Publishable key only; RLS applies. */
export function supabaseBrowser() {
  client ??= createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
  );
  return client;
}
