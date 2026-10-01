"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { Password } from "@/lib/auth-forms";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

const Form = z.object({ password: Password, confirm: z.string() }).refine((f) => f.password === f.confirm, {
  message: "mismatch",
});

/** Sets a password for the signed-in user: after a reset link, or to add one to a magic-link account. */
export async function setPassword(formData: FormData): Promise<void> {
  if (!(await currentUser())) redirect("/login?next=%2Faccount%2Fpassword");
  const parsed = Form.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) {
    const mismatch = parsed.error.issues.some((i) => i.message === "mismatch");
    redirect(
      `/account/password?error=${encodeURIComponent(
        mismatch ? "The two passwords did not match." : "Use at least 10 characters.",
      )}`,
    );
  }
  const supabase = await supabaseServer();
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    const msg =
      error.code === "weak_password"
        ? "That password is too weak. Choose a longer one."
        : error.code === "same_password"
          ? "That is already your password."
          : "Could not save the password. Try again.";
    redirect(`/account/password?error=${encodeURIComponent(msg)}`);
  }
  redirect(`/app?notice=${encodeURIComponent("Password saved.")}`);
}
