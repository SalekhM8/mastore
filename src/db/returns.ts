import { db } from "./client";

/** Return requests: a buyer's return waits here until the seller decides whether it goes back on sale. */

export interface ReturnRequestRow {
  id: string;
  workspace_id: string;
  channel_account_id: string;
  sku_id: string | null;
  external_order_id: string;
  external_line_id: string;
  quantity: number;
  reason: string | null;
  status: "pending" | "restocked" | "not_restocked";
  occurred_at: Date;
}

/** Idempotent on (account, order, line): a return reported twice is one request. Returns true if new. */
export async function createReturnRequest(input: {
  workspaceId: string;
  channelAccountId: string;
  skuId: string;
  externalOrderId: string;
  externalLineId: string;
  quantity: number;
  reason?: string | null;
  occurredAt: string;
}): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    insert into public.return_requests
      (workspace_id, channel_account_id, sku_id, external_order_id, external_line_id, quantity, reason, occurred_at)
    values (${input.workspaceId}, ${input.channelAccountId}, ${input.skuId}, ${input.externalOrderId},
            ${input.externalLineId}, ${input.quantity}, ${input.reason ?? null}, ${input.occurredAt})
    on conflict (channel_account_id, external_order_id, external_line_id) do nothing
    returning id`;
  return rows.length > 0;
}

export async function getReturnRequest(id: string): Promise<ReturnRequestRow | null> {
  const rows = await db()<ReturnRequestRow[]>`select * from public.return_requests where id = ${id}`;
  return rows[0] ?? null;
}

/** Records the decision once; returns false if it was already decided. */
export async function decideReturnRequest(input: {
  id: string;
  status: "restocked" | "not_restocked";
  userId: string;
  ledgerEventSeq?: number;
}): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    update public.return_requests
    set status = ${input.status}, decided_at = now(), decided_by = ${input.userId},
        ledger_event_seq = ${input.ledgerEventSeq ?? null}
    where id = ${input.id} and status = 'pending'
    returning id`;
  return rows.length > 0;
}
