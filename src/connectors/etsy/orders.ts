import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import type { EtsyConfig } from "./config";
import { apiUrl, classify, exchange, headers, moneyToMinor } from "./http";
import { Receipt, Receipts } from "./schemas";

/**
 * Receipts are Etsy's orders. Stock is held when the receipt is paid, so a paid receipt is a sale
 * and a canceled one is a cancellation. Lines are keyed on transaction_id, which is also what a
 * webhook-driven receipt fetch yields, so both paths collapse in the ledger.
 *
 * The receipt payload carries the buyer's name and address. They are never read: the schema
 * only picks out ids, quantities, prices and timestamps.
 */

const PAGE = 100;

type ReceiptT = (typeof Receipt)["_output"];

function iso(epochSeconds: number | null | undefined, fallback: number): string {
  return new Date((epochSeconds ?? fallback) * 1000).toISOString();
}

export function receiptToInbound(r: ReceiptT): NormalisedInbound[] {
  // Etsy writes "Canceled" (a real order, 20 Oct 2026); compare without case.
  const cancelled = r.status.toLowerCase() === "canceled";
  if (!cancelled && !r.is_paid) return [];
  // Fully refunded after dispatch: the sale stands and a return waits for the seller's decision.
  const returned = /fully refunded/i.test(r.status) && r.is_shipped === true;
  const lines = r.transactions.map((t) => {
    if (cancelled) {
      return {
        type: "cancellation" as const,
        externalOrderId: String(r.receipt_id),
        externalLineId: String(t.transaction_id),
        quantity: t.quantity,
        occurredAt: iso(r.updated_timestamp, r.created_timestamp),
      };
    }
    const unit = t.price ? moneyToMinor(t.price) : 0;
    return {
      type: "sale" as const,
      externalOrderId: String(r.receipt_id),
      externalLineId: String(t.transaction_id),
      externalListingId: String(t.listing_id),
      quantity: t.quantity,
      unitPrice: { amountMinor: Number.isFinite(unit) ? unit : 0, currency: "GBP" as const },
      occurredAt: iso(t.paid_timestamp ?? t.created_timestamp, r.created_timestamp),
    };
  });
  if (!returned) return lines;
  return [
    ...lines,
    ...r.transactions.map((t) => ({
      type: "return" as const,
      externalOrderId: String(r.receipt_id),
      externalLineId: String(t.transaction_id),
      quantity: t.quantity,
      occurredAt: iso(r.updated_timestamp, r.created_timestamp),
      reason: "refunded on Etsy",
    })),
  ];
}

/** Receipts modified since a point in time, one page per call. Cursor is the offset. */
export async function pullReceipts(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const offset = cursor ? Number(cursor) : 0;
  const q = new URLSearchParams({
    min_last_modified: String(Math.floor(Date.parse(sinceIso) / 1000)),
    limit: String(PAGE),
    offset: String(offset),
    sort_on: "updated",
    sort_order: "asc",
  });
  const res = await exchange(cfg, apiUrl(`/shops/${encodeURIComponent(shopId)}/receipts?${q}`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order pull");
  const parsed = Receipts.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "etsy.receipts.shape",
      messageForSeller: "Etsy returned an unexpected receipts shape.",
    };
  }
  const items = parsed.data.results.flatMap(receiptToInbound);
  const next = offset + parsed.data.results.length;
  return {
    kind: "ok",
    value: {
      items,
      ...(parsed.data.results.length === PAGE && next < parsed.data.count ? { nextCursor: String(next) } : {}),
    },
  };
}

export async function getReceipt(
  cfg: EtsyConfig,
  token: string,
  shopId: string,
  receiptId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await exchange(
    cfg,
    apiUrl(`/shops/${encodeURIComponent(shopId)}/receipts/${encodeURIComponent(receiptId)}`),
    { method: "GET", headers: headers(cfg, token) },
  );
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order lookup");
  const parsed = Receipt.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "etsy.receipt.shape", messageForSeller: "Etsy returned an unexpected receipt." };
  }
  return { kind: "ok", value: receiptToInbound(parsed.data) };
}
