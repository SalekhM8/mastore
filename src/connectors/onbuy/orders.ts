import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { type OnBuyConfig, SITE_ID } from "./config";
import { apiUrl, classify, exchange, fromOnBuyDate, headers, toMinor, toOnBuyDate } from "./http";
import { type Order, OrdersPage, OrderView } from "./schemas";

/**
 * OnBuy orders. An order takes stock the moment it is placed, so every status except the
 * cancelled and fully refunded ones is a sale; those return the units. Lines are keyed on the
 * order id plus the line's OnBuy reference, so a fetch by id and a poll of the same order collapse.
 *
 * The order carries the buyer's name, email, phone and addresses. The schema does not read them.
 */

type OrderT = (typeof Order)["_output"];

const PAGE = 100;
const RETURNING_STATUSES = /^(cancelled|cancelled_by_seller|cancelled_by_buyer|refunded)$/i;

function normaliseStatus(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, "_");
}

export function orderToInbound(order: OrderT): NormalisedInbound[] {
  const status = normaliseStatus(order.status);
  const returning = RETURNING_STATUSES.test(status);
  const placedAt = fromOnBuyDate(order.date) ?? new Date().toISOString();
  const changedAt = fromOnBuyDate(order.cancelled_at) ?? fromOnBuyDate(order.updated_at) ?? placedAt;
  const out: NormalisedInbound[] = [];
  for (const line of order.products) {
    if (!line.sku) continue;
    const lineId = `${order.order_id}:${line.onbuy_internal_reference}`;
    if (returning) {
      out.push({
        type: "cancellation",
        externalOrderId: order.order_id,
        externalLineId: lineId,
        quantity: line.quantity,
        occurredAt: changedAt,
      });
      continue;
    }
    out.push({
      type: "sale",
      externalOrderId: order.order_id,
      externalLineId: lineId,
      externalListingId: line.sku,
      quantity: line.quantity,
      unitPrice: { amountMinor: toMinor(line.unit_price), currency: "GBP" },
      occurredAt: placedAt,
    });
  }
  return out;
}

/** Orders of every status modified since a point in time. Cursor is the offset. */
export async function pullOrders(
  cfg: OnBuyConfig,
  token: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const offset = cursor ? Number(cursor) : 0;
  const q = new URLSearchParams({
    site_id: String(SITE_ID),
    "filter[status]": "all",
    "filter[modified_since]": toOnBuyDate(sinceIso),
    "sort[modified]": "asc",
    limit: String(PAGE),
    offset: String(offset),
  });
  const res = await exchange(cfg, apiUrl(`/orders?${q}`), { method: "GET", headers: headers(cfg, token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order pull");
  const parsed = OrdersPage.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "onbuy.orders.shape",
      messageForSeller: "OnBuy returned an unexpected orders page.",
    };
  }
  const items = parsed.data.results.flatMap(orderToInbound);
  const total = parsed.data.metadata?.total_rows ?? 0;
  const next = offset + parsed.data.results.length;
  return {
    kind: "ok",
    value: { items, ...(parsed.data.results.length === PAGE && next < total ? { nextCursor: String(next) } : {}) },
  };
}

export async function getOrder(
  cfg: OnBuyConfig,
  token: string,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const q = new URLSearchParams({ site_id: String(SITE_ID) });
  const res = await exchange(cfg, apiUrl(`/orders/${encodeURIComponent(orderId)}?${q}`), {
    method: "GET",
    headers: headers(cfg, token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order lookup");
  const parsed = OrderView.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "onbuy.order.shape", messageForSeller: "OnBuy returned an unexpected order." };
  }
  return { kind: "ok", value: orderToInbound(parsed.data.results) };
}
