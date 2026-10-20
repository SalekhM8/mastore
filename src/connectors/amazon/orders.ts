import type { z } from "zod";
import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { type AmazonConfig, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
import { type Order, type OrderItem, OrderItemsResponse, OrderResponse, OrdersResponse, toMinor } from "./schemas";

/**
 * Orders API v0. An order holds Amazon stock from the moment it is Pending, so every non-cancelled
 * status is a sale and Canceled is a cancellation. Line items are keyed on OrderItemId, the same
 * key the ORDER_CHANGE notification carries, so a poll and a push for the same sale collapse.
 *
 * Buyer name and address live behind a restricted data token we never request. Nothing here can
 * see them.
 */

type OrderT = z.infer<typeof Order>;
type OrderItemT = z.infer<typeof OrderItem>;

const PAGE = 100;

export function orderToInbound(order: OrderT, items: readonly OrderItemT[]): NormalisedInbound[] {
  const cancelled = order.OrderStatus === "Canceled";
  const out: NormalisedInbound[] = [];
  for (const line of items) {
    // Amazon lists order items by ASIN; without a seller SKU we cannot match a listing.
    if (!line.SellerSKU) continue;
    if (cancelled) {
      out.push({
        type: "cancellation",
        externalOrderId: order.AmazonOrderId,
        externalLineId: line.OrderItemId,
        quantity: line.QuantityOrdered,
        occurredAt: order.LastUpdateDate,
      });
      continue;
    }
    const asked = line.BuyerRequestedCancel?.IsBuyerRequestedCancel;
    if (asked === true || asked === "true") {
      out.push({
        type: "cancel_requested",
        externalOrderId: order.AmazonOrderId,
        externalLineId: line.OrderItemId,
        occurredAt: order.LastUpdateDate,
        ...(line.BuyerRequestedCancel?.BuyerCancelReason
          ? { reason: line.BuyerRequestedCancel.BuyerCancelReason }
          : {}),
      });
    }
    const totalMinor = line.ItemPrice ? toMinor(line.ItemPrice.Amount) : 0;
    const unit =
      line.QuantityOrdered > 0 && Number.isFinite(totalMinor) ? Math.round(totalMinor / line.QuantityOrdered) : 0;
    out.push({
      type: "sale",
      externalOrderId: order.AmazonOrderId,
      externalLineId: line.OrderItemId,
      externalListingId: line.SellerSKU,
      quantity: line.QuantityOrdered,
      unitPrice: { amountMinor: unit, currency: "GBP" },
      occurredAt: order.PurchaseDate,
    });
  }
  return out;
}

async function getOrderItems(
  cfg: AmazonConfig,
  token: string,
  orderId: string,
): Promise<PushResult<readonly OrderItemT[]>> {
  const out: OrderItemT[] = [];
  let next: string | undefined;
  do {
    const q = next ? `?NextToken=${encodeURIComponent(next)}` : "";
    const res = await exchange(cfg, apiUrl(cfg, `/orders/v0/orders/${encodeURIComponent(orderId)}/orderItems${q}`), {
      method: "GET",
      headers: apiHeaders(token),
    });
    if (res.kind !== "ok") return res;
    const x = res.value;
    if (x.status < 200 || x.status >= 300) return classify(x, "order items lookup");
    const parsed = OrderItemsResponse.safeParse(x.json);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "amazon.order_items.shape",
        messageForSeller: "Amazon returned unexpected order items.",
      };
    }
    out.push(...parsed.data.payload.OrderItems);
    next = parsed.data.payload.NextToken;
  } while (next);
  return { kind: "ok", value: out };
}

/** Orders updated since a point in time. One page of orders per call; items are fetched per order. */
export async function pullOrders(
  cfg: AmazonConfig,
  token: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const q = new URLSearchParams({ MarketplaceIds: UK_MARKETPLACE_ID, MaxResultsPerPage: String(PAGE) });
  if (cursor) q.set("NextToken", cursor);
  else q.set("LastUpdatedAfter", sinceIso);
  const res = await exchange(cfg, apiUrl(cfg, `/orders/v0/orders?${q}`), { method: "GET", headers: apiHeaders(token) });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order pull");
  const parsed = OrdersResponse.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.orders.shape",
      messageForSeller: "Amazon returned an unexpected orders shape.",
    };
  }
  const items: NormalisedInbound[] = [];
  for (const order of parsed.data.payload.Orders) {
    // Nothing to do for a status that neither holds nor releases stock.
    if (order.OrderStatus === "PendingAvailability") continue;
    const lines = await getOrderItems(cfg, token, order.AmazonOrderId);
    if (lines.kind !== "ok") return lines;
    items.push(...orderToInbound(order, lines.value));
  }
  const next = parsed.data.payload.NextToken;
  return { kind: "ok", value: { items, ...(next ? { nextCursor: next } : {}) } };
}

/** One order by id, for the ORDER_CHANGE path. */
export async function getOrder(
  cfg: AmazonConfig,
  token: string,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await exchange(cfg, apiUrl(cfg, `/orders/v0/orders/${encodeURIComponent(orderId)}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "order lookup");
  const parsed = OrderResponse.safeParse(x.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "amazon.order.shape", messageForSeller: "Amazon returned an unexpected order." };
  }
  const lines = await getOrderItems(cfg, token, orderId);
  if (lines.kind !== "ok") return lines;
  return { kind: "ok", value: orderToInbound(parsed.data.payload, lines.value) };
}
