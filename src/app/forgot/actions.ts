"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { appUrl, Email } from "@/lib/auth-forms";
import { supabaseServer } from "@/lib/supabase/server";

const Form = z.object({ email: Email });

/** Sends the reset link. Always answers "sent" so the form cannot be used to probe for accounts. */
export async function requestPasswordReset(formData: FormData): Promise<void> {
  const parsed = Form.safeParse({ email: formData.get("email") });
  if (!parsed.success) redirect("/forgot?error=Enter+a+valid+email+address");
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${appUrl()}/auth/confirm?next=${encodeURIComponent("/account/password")}`,
  });
  if (error?.code === "over_email_send_rate_limit") {
    redirect(`/forgot?error=${encodeURIComponent("Too many emails in the last hour. Try again shortly.")}`);
  }
  redirect("/forgot?sent=1");
}
