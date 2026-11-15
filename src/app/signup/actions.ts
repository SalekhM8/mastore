"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { cleanSource } from "@/domain/attribution";
import { appUrl, Email, Password } from "@/lib/auth-forms";
import { supabaseServer } from "@/lib/supabase/server";

const SENT_TO_COOKIE = "mastore_sent_to";

const Form = z.object({ email: Email, password: Password });

/**
 * Email and password sign-up. Supabase emails a confirmation link; until it is clicked the
 * account cannot sign in. Existing addresses get the same "check your inbox" message so the
 * form does not reveal who already has an account.
 */
export async function signUp(formData: FormData): Promise<void> {
  const parsed = Form.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) {
    redirect(`/signup?error=${encodeURIComponent("Enter a valid email and a password of at least 10 characters.")}`);
  }
  const source = cleanSource(formData.get("src"));
  const rawNext = formData.get("next");
  const next =
    typeof rawNext === "string" && /^\/invite\/[A-Za-z0-9_-]{20,}$/.test(rawNext) ? rawNext : "/app/onboarding";
  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      emailRedirectTo: `${appUrl()}/auth/confirm?next=${encodeURIComponent(next)}`,
      ...(source ? { data: { signup_source: source } } : {}),
    },
  });
  if (error) {
    const msg =
      error.code === "weak_password"
        ? "That password is too weak. Choose a longer one."
        : error.code === "over_email_send_rate_limit"
          ? "Too many sign-ups in the last hour. Try again shortly."
          : "Could not create the account. Try again in a minute.";
    redirect(`/signup?error=${encodeURIComponent(msg)}`);
  }
  // A session comes back only when confirmation is off; then go straight in.
  if (data.session) redirect(next);
  // The address is shown back on the next page. It travels in a short-lived cookie, never in the
  // page address, where ad pixels and analytics would read it.
  (await cookies()).set(SENT_TO_COOKIE, parsed.data.email, {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 60 * 10,
    path: "/signup",
  });
  redirect("/signup?sent=1");
}
