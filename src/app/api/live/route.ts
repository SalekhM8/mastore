import { supabaseServer } from "@/lib/supabase/server";

/**
 * A cheap "has anything changed?" probe for open app pages. Returns the newest activity entry and
 * the newest stock change for the signed-in user's workspaces (RLS applies). Pages poll it and
 * re-render only when the marker moves.
 */
export async function GET(): Promise<Response> {
  const supabase = await supabaseServer();
  const [activity, stock] = await Promise.all([
    supabase.from("activity_log").select("created_at").order("created_at", { ascending: false }).limit(1),
    supabase.from("sku_stock").select("updated_at").order("updated_at", { ascending: false }).limit(1),
  ]);
  const marker = `${activity.data?.[0]?.created_at ?? ""}|${stock.data?.[0]?.updated_at ?? ""}`;
  return Response.json({ marker }, { headers: { "Cache-Control": "no-store" } });
}
