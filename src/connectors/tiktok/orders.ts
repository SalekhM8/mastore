import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { type TikTokConfig, V } from "./config";
import { call, unwrap } from "./http";
import type { Shop } from "./products";
import { type Order, OrderSearch, OrdersById } from "./schemas";

/**
 * TikTok Shop orders. Stock is committed the moment an order is placed, so every status except
 * CANCELLED is a sale; CANCELLED, or a line whose display_status is CANCELLED, is a cancellation.
 * A line item is one unit, keyed by its own id, so a poll and a webhook-driven fetch of the same
 * order collapse in the ledger.
 *
 * The order carries a recipient address and buyer email. The schema does not read them.
 */

type OrderT = (typeof Order)["_output"];

const PAGE = 100;

function iso(epochSeconds: number | null | undefined, fallback: number): string {
  return new Date((epochSeconds ?? fallback) * 1000).toISOString();
}

function toMinor(s: string | undefined): number {
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function orderToInbound(order: OrderT): NormalisedInbound[] {
  const cancelledOrder = order.status === "CANCELLED";
  const out: NormalisedInbound[] = [];
  for (const line of order.line_items) {
    const productId = line.product_id;
    if (!productId) continue;
    const cancelled = cancelledOrder || line.display_status === "CANCELLED";
    if (cancelled) {
      out.push({
        type: "cancellation",
        externalOrderId: order.id,
        externalLineId: line.id,
        quantity: 1,
        occurredAt: iso(order.cancel_time ?? order.update_time, order.create_time),
      });
      continue;
    }
    out.push({
      type: "sale",
      externalOrderId: order.id,
      externalLineId: line.id,
      externalListingId: productId,
      quantity: 1,
      unitPrice: { amountMinor: toMinor(line.sale_price ?? line.original_price), currency: "GBP" },
      occurredAt: iso(order.paid_time ?? order.create_time, order.create_time),
    });
  }
  return out;
}

/** Orders updated since a point in time. Cursor is TikTok's page token. */
export async function searchOrders(
  cfg: TikTokConfig,
  shop: Shop,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const res = await call(cfg, {
    method: "POST",
    path: `/order/${V}/orders/search`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: {
      page_size: String(PAGE),
      sort_field: "update_time",
      sort_order: "ASC",
      ...(cursor ? { page_token: cursor } : {}),
    },
    json: { update_time_ge: Math.floor(Date.parse(sinceIso) / 1000) },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "order pull");
  if (data.kind !== "ok") return data;
  const parsed = OrderSearch.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.orders.shape",
      messageForSeller: "TikTok Shop returned an unexpected orders page.",
    };
  }
  const items = parsed.data.orders.flatMap(orderToInbound);
  const next = parsed.data.next_page_token;
  return { kind: "ok", value: { items, ...(next ? { nextCursor: next } : {}) } };
}

export async function getOrder(
  cfg: TikTokConfig,
  shop: Shop,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await call(cfg, {
    method: "GET",
    path: `/order/${V}/orders`,
    token: shop.token,
    shopCipher: shop.cipher,
    query: { ids: orderId },
  });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "order lookup");
  if (data.kind !== "ok") return data;
  const parsed = OrdersById.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.order.shape",
      messageForSeller: "TikTok Shop returned an unexpected order.",
    };
  }
  return { kind: "ok", value: parsed.data.orders.flatMap(orderToInbound) };
}
