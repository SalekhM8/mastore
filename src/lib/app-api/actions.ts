import { createClient } from "@supabase/supabase-js";
import type { ActionResponse } from "@/contract/app-v1";
import { OperationError } from "@/lib/operations/catalogue";
import { type AppContext, appError, appJson, bearerToken } from "./context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True for an id shaped like the ones Mastore makes. Anything else is not found, without a query. */
export function isId(id: string): boolean {
  return UUID.test(id);
}

/** The JSON body, or null when there isn't one that parses. */
export async function body(req: Request): Promise<Record<string, unknown> | null> {
  const b = (await req.json().catch(() => null)) as unknown;
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
}

/**
 * Runs one of the operations the web's forms call (src/lib/operations) as the signed-in user, and
 * answers with what the seller should be told. A problem the seller can fix comes back as "invalid"
 * with the operation's own words, exactly what the web shows for it.
 */
export async function act(
  ctx: AppContext,
  run: (actor: { workspaceId: string; userId: string; via: "app" }) => Promise<string>,
) {
  try {
    const notice = await run({ workspaceId: ctx.workspace.id, userId: ctx.userId, via: "app" });
    return appJson<ActionResponse>({ notice });
  } catch (e) {
    if (e instanceof OperationError) return appError("invalid", e.message);
    throw e;
  }
}

/**
 * Supabase as the signed-in seller, for the few database functions that check membership
 * themselves (retry_push_job): they run with the seller's own rights, exactly as from the web.
 */
export function asSeller(req: Request) {
  const token = bearerToken(req) ?? "";
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  );
}
