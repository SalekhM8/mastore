import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import type { DepopConfig } from "./config";
import { apiUrl, classify, exchange, headers, toMinor } from "./http";
import { Order, OrdersPage } from "./schemas";

/**
 * Depop orders. Every Depop listing sells one unit per line item; a purchase takes the item off
 * sale at once, so every order is a sale on creation. A CANCELLED order returns the unit. Full
 * refunds leave the item marked sold on Depop; the seller relists by hand if it comes back.
 * Lines are keyed on purchase_item_id, so a webhook fetch and a poll of the same order collapse.
 *
 * The order carries the buyer's name and address. The schema does not read them.
 */

type OrderT = (typeof Order)["_output"];

const PAGE = 100;

export function orderToInbound(order: OrderT): NormalisedInbound[] {
  const cancelled = order.status === "CANCELLED";
  const out: NormalisedInbound[] = [];
  for (const line of order.line_items) {
    const sku = line.sku ?? String(line.product_id);
    if (cancelled) {
      out.push({
        type: "cancellation",
        externalOrderId: order.purchase_id,
        externalLineId: String(line.purchase_item_id),
        quantity: 1,
        occurredAt: order.refund_summary?.refund_date ?? order.created_at,
      });
      continue;
    }
    out.push({
      type: "sale",
      externalOrderId: order.purchase_id,
      externalLineId: String(line.purchase_item_id),
      externalListingId: sku,
      quantity: 1,
      unitPrice: { amountMinor: toMinor(line.sold_price ?? line.original_price), currency: "GBP" },
      occurredAt: order.created_at,
    });
    // A refund after the sale: the item may come back. Mastore asks the seller before restocking.
    if (order.status === "REFUNDED") {
      out.push({
        type: "return",
        externalOrderId: order.purchase_id,
        externalLineId: String(line.purchase_item_id),
        quantity: 1,
        occurredAt: order.refund_summary?.refund_date ?? order.created_at,
        reason: "refunded on Depop",
      });
    }
  }
  return out;
}

/** Orders created since a point in time, one page per call. Cursor is Depop's opaque cursor. */
export async function pullOrders(
  cfg: DepopConfig,
  token: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const q = new URLSearchParams({ limit: String(PAGE), from: sinceIso, ...(cursor ? { cursor } : {}) });
  const res = await exchange(cfg, apiUrl(cfg, `/api/v1/orders/?${q}`), { method: "GET", headers: headers(token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order pull");
  const parsed = OrdersPage.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "depop.orders.shape",
      messageForSeller: "Depop returned an unexpected orders page.",
    };
  }
  const items = parsed.data.data.flatMap(orderToInbound);
  const next = parsed.data.meta?.has_more && parsed.data.meta.cursor ? parsed.data.meta.cursor : undefined;
  return { kind: "ok", value: { items, ...(next ? { nextCursor: next } : {}) } };
}

export async function getOrder(
  cfg: DepopConfig,
  token: string,
  purchaseId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await exchange(cfg, apiUrl(cfg, `/api/v1/orders/${encodeURIComponent(purchaseId)}/`), {
    method: "GET",
    headers: headers(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order lookup");
  const parsed = Order.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "depop.order.shape", messageForSeller: "Depop returned an unexpected order." };
  }
  return { kind: "ok", value: orderToInbound(parsed.data) };
}
