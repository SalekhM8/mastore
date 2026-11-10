"use server";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/db/client";
import { cleanSource } from "@/domain/attribution";
import { SIGNUP_SOURCE_COOKIE } from "@/lib/google-sign-in";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

const Form = z.object({ name: z.string().trim().min(2).max(60) });

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "workspace"}-${randomBytes(2).toString("hex")}`;
}

export async function createWorkspace(formData: FormData): Promise<void> {
  const parsed = Form.safeParse({ name: formData.get("name") });
  if (!parsed.success) redirect("/app/onboarding?error=Use+2+to+60+characters");
  const supabase = await supabaseServer();
  const { data: id, error } = await supabase.rpc("create_workspace", {
    p_name: parsed.data.name,
    p_slug: slugify(parsed.data.name),
  });
  if (error) redirect(`/app/onboarding?error=${encodeURIComponent("Could not create the workspace. Try again.")}`);
  // Where the seller came from (?src= on the first visit, carried through sign-up), for the scoreboard.
  const user = await currentUser();
  if (user && typeof id === "string") {
    const rows = await db()<{ src: string | null }[]>`
      select raw_user_meta_data->>'signup_source' as src from auth.users where id = ${user.id}`;
    // Google sign-ups carry it in a cookie instead (no sign-up metadata on that route).
    const source = cleanSource(rows[0]?.src) ?? cleanSource((await cookies()).get(SIGNUP_SOURCE_COOKIE)?.value);
    if (source)
      await db()`update public.workspaces set signup_source = ${source} where id = ${id} and signup_source is null`;
  }
  // A shop install started in a marketplace's app store is waiting: confirm it first.
  if ((await cookies()).get(PENDING_CONNECT_COOKIE)?.value) redirect("/connect/confirm?welcome=1");
  // No card to start: the trial is free for 14 days and the seller picks a plan on Billing when ready.
  redirect("/app/channels?welcome=1");
}
