"use server";

import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { db, json } from "@/db/client";
import { cleanSource } from "@/domain/attribution";
import { contactPhone } from "@/domain/phone";
import { sellsOn, sellsOnLabels } from "@/domain/sells-on";
import { NEW_ITEMS_PER_MONTH, ORDERS_PER_MONTH, volume, welcomeCategory } from "@/domain/welcome-savings";
import { sendEmail } from "@/lib/email";
import { SIGNUP_SOURCE_COOKIE } from "@/lib/google-sign-in";
import { PENDING_CONNECT_COOKIE } from "@/lib/pending-connect";
import { billingConfigured } from "@/lib/stripe";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { recordUsage } from "@/lib/usage";

const Form = z.object({ name: z.string().trim().min(2).max(60) });

/** Where new-signup alerts go. */
const FOUNDER_INBOX = "hello@mastorehq.com";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${base || "workspace"}-${randomBytes(2).toString("hex")}`;
}

/**
 * The furthest welcome step a seller has reached (1 to 4), kept on their own account so we can see
 * where people stop, without relying on analytics cookies. Never moves backwards.
 */
export async function markWelcomeStep(step: number): Promise<void> {
  if (!Number.isInteger(step) || step < 1 || step > 4) return;
  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getUser();
  if (!data.user) return;
  const reached = Number(data.user.user_metadata?.welcome_step ?? 0);
  if (reached >= step) return;
  await supabase.auth.updateUser({ data: { welcome_step: step } });
}

export async function createWorkspace(formData: FormData): Promise<void> {
  const parsed = Form.safeParse({ name: formData.get("name") });
  if (!parsed.success) redirect("/app/onboarding?error=Use+2+to+60+characters+for+your+shop+name");
  const phone = contactPhone(formData.get("phone"));
  if (!phone) {
    redirect(
      `/app/onboarding?error=${encodeURIComponent("Enter a mobile number we can reach you on, for example 07700 900123.")}`,
    );
  }
  const sells = sellsOn(formData.getAll("sells_on"));
  if (sells.length === 0) {
    redirect(`/app/onboarding?error=${encodeURIComponent('Tick where you sell, or "Not selling yet".')}`);
  }
  // The welcome's "What do you sell?" answers. Optional: a missing or odd one is simply not kept.
  const category = welcomeCategory(formData.get("category"));
  const orders = volume(formData.get("orders_per_month"), ORDERS_PER_MONTH);
  const newItems = volume(formData.get("new_items_per_month"), NEW_ITEMS_PER_MONTH);
  const supabase = await supabaseServer();
  const { data: id, error } = await supabase.rpc("create_workspace", {
    p_name: parsed.data.name,
    p_slug: slugify(parsed.data.name),
  });
  if (error) redirect(`/app/onboarding?error=${encodeURIComponent("Could not create the workspace. Try again.")}`);
  // Card first: a workspace made from now on starts its 7 free days by adding a card on Billing, and
  // nothing else in the app opens until it has (domain/billing.ts cardFirstPending). Workspaces made
  // before this keep the trial they started with.
  if (typeof id === "string") {
    // json(): a string parameter cast to ::jsonb is stored as a JSON string, which turns settings into an array.
    const sql = db();
    await sql`update public.workspaces set settings = settings || ${json(sql, { card_first: true })}
      where id = ${id}`;
  }
  // The number is the seller's own contact detail: kept on their account, not on the workspace, so
  // team members they invite later never see it. Failing to save it does not stop them getting in.
  // setup_started_at starts the "fully synced" countdown on Marketplaces.
  await supabase.auth.updateUser({
    data: {
      contact_phone: phone,
      sells_on: sells,
      category: category?.id ?? null,
      orders_per_month: orders,
      new_items_per_month: newItems,
      setup_started_at: new Date().toISOString(),
    },
  });
  // Where the seller came from (?src= on the first visit, carried through sign-up), for the scoreboard.
  const user = await currentUser();
  let from: string | null = null;
  if (user && typeof id === "string") {
    const rows = await db()<{ src: string | null }[]>`
      select raw_user_meta_data->>'signup_source' as src from auth.users where id = ${user.id}`;
    // Google sign-ups carry it in a cookie instead (no sign-up metadata on that route).
    const source = cleanSource(rows[0]?.src) ?? cleanSource((await cookies()).get(SIGNUP_SOURCE_COOKIE)?.value);
    if (source)
      await db()`update public.workspaces set signup_source = ${source} where id = ${id} and signup_source is null`;
    from = source;
  }
  if (typeof id === "string") {
    // Places, not names: which marketplaces a new seller says they are on, to judge who the adverts bring.
    const places = sells.filter((s) => s !== "none" && s !== "other").length;
    recordUsage({ workspaceId: id, userId: user?.id }, "workspace_created", {
      sells_on: sells.join(","),
      places,
      source: from,
      category: category?.id ?? null,
      orders_per_month: orders,
      new_items_per_month: newItems,
    });
  }
  // Tell the founder straight away, after the seller is on their way: who, how to reach them, and
  // where they came from. The email helper never logs the address or the body.
  if (user) {
    const shop = parsed.data.name;
    const lines = [
      `Shop: ${shop}`,
      `Email: ${user.email ?? "none"}`,
      `Mobile: ${phone}`,
      `WhatsApp: https://wa.me/${phone.slice(1)}`,
      `Sells on: ${sellsOnLabels(sells)}`,
      `Sells mostly: ${category?.label ?? "not said"}`,
      `Orders a month: ${orders ?? "not said"}`,
      `New items a month: ${newItems ?? "not said"}`,
      `Came from: ${from ?? "not known (typed the address, or a link from a messaging app)"}`,
    ];
    after(() =>
      sendEmail({
        to: FOUNDER_INBOX,
        subject: `New Mastore signup: ${shop}`,
        text: lines.join("\n"),
        html: `<p>${lines.map(escapeHtml).join("<br>")}</p>`,
      }).then(() => undefined),
    );
  }
  // The card comes first: 7 days free, nothing taken until day 8. Billing sends the seller on to their
  // marketplaces (or to a waiting app-store install) once Stripe has the card (billing/started).
  if (billingConfigured()) redirect("/app/billing?start=1&welcome=1");
  // A shop install started in a marketplace's app store is waiting: confirm it first.
  if ((await cookies()).get(PENDING_CONNECT_COOKIE)?.value) redirect("/connect/confirm?welcome=1");
  redirect("/app/channels?welcome=1");
}
