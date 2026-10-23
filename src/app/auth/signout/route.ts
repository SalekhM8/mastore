import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";

/**
 * Signs out. From an invite meant for another email, `next` brings the seller back to that invite
 * (signed out, with its sign in and sign up buttons) instead of a bare login page. Only an invite
 * path is followed: anything else goes to /login.
 */
export async function POST(req: Request): Promise<Response> {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  const form = await req.formData().catch(() => null);
  const next = form?.get("next");
  redirect(typeof next === "string" && /^\/invite\/[A-Za-z0-9_-]+$/.test(next) ? next : "/login");
}
