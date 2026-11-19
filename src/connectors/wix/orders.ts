import { z } from "zod";
import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { listingId, STORES_APP_ID, type WixConfig } from "./config";
import { getJson, sendJson, toMinor } from "./http";

/**
 * Wix orders. An approved order has taken stock. Units come back only when Wix says it restocked
 * them: the seller chooses that when cancelling or refunding, and each line then carries the count
 * (`restockQuantity`; seen on a live store, 17 Nov 2026). Each line is one
 * variant of one Wix Stores product, which is exactly what a Mastore listing on Wix is, so a line
 * maps straight to its listing. Lines for anything that is not a Stores product (a booking, a gift
 * card, a custom line) are not stock and are skipped.
 *
 * An order carries the buyer's name, email, phone and addresses. The schema below does not read them.
 */

const Price = z.object({ amount: z.union([z.string(), z.number()]).optional() }).passthrough();

const LineItem = z
  .object({
    id: z.string(),
    quantity: z.coerce.number().int().nonnegative().optional(),
    /** How many of this line Wix has put back into stock (a cancellation or refund with restock). */
    restockQuantity: z.coerce.number().int().nonnegative().nullish(),
    catalogReference: z
      .object({
        catalogItemId: z.string().optional(),
        appId: z.string().optional(),
        options: z.object({ variantId: z.string().nullish() }).passthrough().nullish(),
      })
      .passthrough()
      .nullish(),
    price: Price.nullish(),
  })
  .passthrough();

export const Order = z
  .object({
    id: z.string(),
    status: z.string().optional(),
    currency: z.string().optional(),
    createdDate: z.string().optional(),
    updatedDate: z.string().optional(),
    purchasedDate: z.string().optional(),
    imported: z.boolean().optional(),
    channelInfo: z.object({ type: z.string().optional() }).passthrough().nullish(),
    lineItems: z.array(LineItem).default([]),
  })
  .passthrough();
type OrderT = z.infer<typeof Order>;

const SearchResponse = z.object({
  orders: z.array(z.unknown()).default([]),
  metadata: z
    .object({
      hasNext: z.boolean().optional(),
      cursors: z.object({ next: z.string().nullish() }).passthrough().nullish(),
    })
    .passthrough()
    .nullish(),
});

/**
 * Marketplaces Mastore connects to directly. When Wix's own multichannel tools copy one of their
 * orders into Wix, Mastore has already counted that sale from the marketplace itself.
 */
const COUNTED_ELSEWHERE = new Set(["EBAY", "AMAZON", "ETSY", "TIKTOK"]);

function iso(s: string | undefined, fallback: string): string {
  if (!s) return fallback;
  const t = Date.parse(s);
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

/**
 * One order as sales and units given back. Orders still awaiting payment produce nothing yet.
 *
 * Units are given back only as far as Wix restocked them, so a seller who cancels or refunds without
 * restocking (a damaged item) keeps the lower count everywhere. `restockAll` is the cancel event's
 * own flag, used when a line does not carry its count.
 */
export function orderToInbound(raw: unknown, now: Date, opts: { restockAll?: boolean } = {}): NormalisedInbound[] {
  const parsed = Order.safeParse(raw);
  if (!parsed.success) return [];
  const order: OrderT = parsed.data;
  const status = (order.status ?? "").toUpperCase();
  if (status !== "APPROVED" && status !== "CANCELED") return [];
  // An order brought in by a migration tool is history, not a new sale.
  if (order.imported) return [];
  if (COUNTED_ELSEWHERE.has((order.channelInfo?.type ?? "").toUpperCase())) return [];
  const placedAt = iso(order.purchasedDate ?? order.createdDate, now.toISOString());
  const changedAt = iso(order.updatedDate, placedAt);
  const out: NormalisedInbound[] = [];
  for (const line of order.lineItems) {
    const ref = line.catalogReference;
    if (!ref?.catalogItemId || ref.appId !== STORES_APP_ID) continue;
    const quantity = line.quantity ?? 0;
    if (quantity <= 0) continue;
    const lineId = `${order.id}_${line.id}`;
    const back = Math.min(quantity, line.restockQuantity ?? (opts.restockAll ? quantity : 0));
    if (status === "APPROVED") {
      out.push({
        type: "sale",
        externalOrderId: order.id,
        externalLineId: lineId,
        externalListingId: listingId(ref.catalogItemId, ref.options?.variantId),
        quantity,
        unitPrice: { amountMinor: toMinor(line.price?.amount), currency: "GBP" },
        occurredAt: placedAt,
      });
    }
    // Cancelled, or refunded with the items put back on sale (the order stays approved).
    if (back > 0) {
      out.push({
        type: "cancellation",
        externalOrderId: order.id,
        externalLineId: lineId,
        quantity: back,
        occurredAt: changedAt,
      });
    }
  }
  return out;
}

/** The order inside an order event, wherever that event keeps it. */
export function orderOfEvent(data: Record<string, unknown>): unknown {
  const action = data.actionEvent as { body?: { order?: unknown } } | undefined;
  const updated = data.updatedEvent as { currentEntity?: unknown } | undefined;
  const created = data.createdEvent as { entity?: unknown } | undefined;
  return action?.body?.order ?? updated?.currentEntity ?? created?.entity;
}

export async function getOrder(
  cfg: WixConfig,
  token: string,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await getJson(cfg, token, `/ecom/v1/orders/${encodeURIComponent(orderId)}`, "order lookup");
  if (res.kind !== "ok") return res;
  const order = (res.value as { order?: unknown } | undefined)?.order;
  return { kind: "ok", value: orderToInbound(order, cfg.now ? cfg.now() : new Date()) };
}

/**
 * Approved and cancelled orders changed since a point in time, oldest change first. The cursor is
 * Wix's own; it already remembers the filter and the order.
 */
export async function pullOrders(
  cfg: WixConfig,
  token: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const search = cursor
    ? { cursorPaging: { limit: 100, cursor } }
    : {
        filter: { updatedDate: { $gte: new Date(sinceIso).toISOString() }, status: { $in: ["APPROVED", "CANCELED"] } },
        sort: [{ fieldName: "updatedDate", order: "ASC" }],
        cursorPaging: { limit: 100 },
      };
  const res = await sendJson(cfg, token, "POST", "/ecom/v1/orders/search", { search }, "order search");
  if (res.kind !== "ok") return res;
  const parsed = SearchResponse.safeParse(res.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "wix.orders.shape",
      messageForSeller: "Wix returned an unexpected list of orders.",
    };
  }
  const now = cfg.now ? cfg.now() : new Date();
  const items = parsed.data.orders.flatMap((o) => orderToInbound(o, now));
  const next = parsed.data.metadata?.hasNext ? parsed.data.metadata.cursors?.next : null;
  return { kind: "ok", value: next ? { items, nextCursor: next } : { items } };
}

/** The cancel event's own "put everything back" flag, when the event carries one. */
export function restockAllOfEvent(data: Record<string, unknown>): boolean | undefined {
  const flag = (data.actionEvent as { body?: { restockAllItems?: unknown } } | undefined)?.body?.restockAllItems;
  return typeof flag === "boolean" ? flag : undefined;
}
