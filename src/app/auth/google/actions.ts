"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { cleanSource } from "@/domain/attribution";
import { appUrl } from "@/lib/auth-forms";
import { SIGNUP_SOURCE_COOKIE } from "@/lib/google-sign-in";
import { supabaseServer } from "@/lib/supabase/server";

/** Only a path on this site: "//host" and "/\\host" would send the browser elsewhere. */
const SafeNext = z
  .string()
  .startsWith("/")
  .refine((s) => !s.startsWith("//") && !s.startsWith("/\\"))
  .catch("/app");

/**
 * "Continue with Google" on sign-in and sign-up. Google sends the seller back to /auth/confirm with a
 * code, which becomes the session. A new address gets an account; with no workspace yet, /app sends
 * them to onboarding like any new seller.
 */
export async function continueWithGoogle(formData: FormData): Promise<void> {
  const next = SafeNext.parse(formData.get("next") ?? "/app");
  const back = formData.get("from") === "signup" ? "/signup" : "/login";
  const source = cleanSource(formData.get("src"));
  if (source) {
    (await cookies()).set(SIGNUP_SOURCE_COOKIE, source, {
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      maxAge: 60 * 60 * 24,
      path: "/",
    });
  }
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${appUrl()}/auth/confirm?next=${encodeURIComponent(next)}` },
  });
  if (error || !data.url) {
    redirect(
      `${back}?error=${encodeURIComponent("Google sign-in is not available right now. Use your email instead.")}`,
    );
  }
  redirect(data.url);
}
