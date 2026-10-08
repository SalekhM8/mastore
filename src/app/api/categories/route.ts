import type { NextRequest } from "next/server";
import { searchCategoriesFor } from "@/jobs/listing-plan";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

/** Category search for one of the signed-in seller's connected accounts. ?account=<id>&q=<text> */
export async function GET(request: NextRequest): Promise<Response> {
  if (!(await currentUser())) return new Response("sign in", { status: 401 });
  const account = request.nextUrl.searchParams.get("account") ?? "";
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/.test(account) || q.length < 2) return Response.json({ results: [] });
  // RLS: the account must be visible to this user, which proves it is in their workspace.
  const supabase = await supabaseServer();
  const { data } = await supabase.from("channel_accounts").select("workspace_id").eq("id", account).maybeSingle();
  if (!data) return Response.json({ results: [] }, { status: 404 });
  const results = await searchCategoriesFor(data.workspace_id, account, q);
  return Response.json({ results }, { headers: { "Cache-Control": "private, max-age=300" } });
}
