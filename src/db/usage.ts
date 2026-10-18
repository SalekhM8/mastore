import { monthStartUk } from "@/domain/plans";
import { db } from "./client";

/**
 * Orders this calendar month (UK time): distinct marketplace orders that sold at least one linked
 * item. A sale on a listing Mastore does not know yet is not counted. Service connection only.
 */
export async function ordersThisMonth(workspaceId: string, now = new Date()): Promise<number> {
  const since = monthStartUk(now).toISOString();
  const rows = await db()<{ n: number }[]>`
    select count(distinct (source_channel_account_id, metadata->>'external_order_id'))::int as n
    from public.ledger_events
    where workspace_id = ${workspaceId} and kind = 'sale' and occurred_at >= ${since}`;
  return rows[0]?.n ?? 0;
}

export async function memberCount(workspaceId: string): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select count(*)::int as n from public.workspace_members where workspace_id = ${workspaceId}`;
  return rows[0]?.n ?? 0;
}
