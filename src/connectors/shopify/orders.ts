import { z } from "zod";
import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { gid, listingId, numericId, type ShopifyConfig } from "./config";
import { graphql, toMinor } from "./http";

/**
 * Shopify orders, in the two shapes they arrive in: the webhook's JSON (snake_case, numeric ids) and
 * the GraphQL Admin API's (camelCase, global ids). Both become the same sales and cancellations.
 *
 * The sale is the order's creation: Shopify takes the stock off "available" the moment an order is
 * placed, paid or not, so that is when the other marketplaces must lose it too. Stock comes back only
 * where the seller chose to restock it: a refund line with restock type "cancel" (the order was
 * cancelled with "restock items") or "return" (a returned item restocked) gives the units back at once,
 * because Shopify has already put them back on sale. Waiting for the seller in Mastore as well would
 * count the unit twice: the drift check follows Shopify's higher count, then "put back on sale" adds it
 * again. The seller made the restock choice in Shopify. A refund without restocking changes nothing,
 * on Shopify or in Mastore.
 *
 * An order carries the buyer's name, email, phone and addresses. Nothing below reads them, and the
 * GraphQL queries never ask for them.
 */

/**
 * Marketplaces Mastore connects to directly. Shopify's own tools (Marketplace Connect, the TikTok and
 * Amazon channels) copy their orders into Shopify; Mastore has already counted those at the source.
 */
const COUNTED_ELSEWHERE = /\b(ebay|amazon|etsy|tiktok)\b/i;

/** Where an order placed in Shopify itself says it came from. Anything else may be another app's copy. */
const OWN_SOURCES = new Set(["web", "pos", "shopify_draft_order", "iphone", "android", "checkout"]);

const Id = z.union([z.string(), z.number()]).transform((v) => String(v));

const RestRefund = z
  .object({
    id: Id,
    order_id: Id.optional(),
    created_at: z.string().optional(),
    refund_line_items: z
      .array(
        z
          .object({
            line_item_id: Id,
            quantity: z.coerce.number().int(),
            restock_type: z.string().nullish(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

const RestOrder = z
  .object({
    id: Id,
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    cancelled_at: z.string().nullish(),
    source_name: z.string().nullish(),
    line_items: z
      .array(
        z
          .object({
            id: Id,
            product_id: Id.nullish(),
            variant_id: Id.nullish(),
            quantity: z.coerce.number().int(),
            price: z.union([z.string(), z.number()]).nullish(),
            gift_card: z.boolean().nullish(),
          })
          .passthrough(),
      )
      .default([]),
    refunds: z.array(z.unknown()).default([]),
  })
  .passthrough();

function iso(s: string | null | undefined, fallback: string): string {
  if (!s) return fallback;
  const t = Date.parse(s);
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

interface Line {
  id: string;
  productId: string;
  variantId: string;
  quantity: number;
  priceMinor: number;
  giftCard: boolean;
}
interface RefundLine {
  lineId: string;
  quantity: number;
  restockType: string;
}

function inboundOf(
  orderId: string,
  placedAt: string,
  lines: readonly Line[],
  refunds: readonly { at: string; lines: readonly RefundLine[] }[],
): NormalisedInbound[] {
  const out: NormalisedInbound[] = [];
  for (const line of lines) {
    // Custom lines and gift cards are not stock.
    if (!line.variantId || !line.productId || line.giftCard || line.quantity <= 0) continue;
    out.push({
      type: "sale",
      externalOrderId: orderId,
      externalLineId: line.id,
      externalListingId: listingId(line.productId, line.variantId),
      quantity: line.quantity,
      unitPrice: { amountMinor: line.priceMinor, currency: "GBP" },
      occurredAt: placedAt,
    });
  }
  out.push(...refundInbound(orderId, refunds));
  return out;
}

function refundInbound(
  orderId: string,
  refunds: readonly { at: string; lines: readonly RefundLine[] }[],
): NormalisedInbound[] {
  const out: NormalisedInbound[] = [];
  for (const r of refunds) {
    for (const l of r.lines) {
      const type = l.restockType.toLowerCase();
      if (l.quantity <= 0) continue;
      if (type === "cancel" || type === "return" || type === "legacy_restock") {
        out.push({
          type: "cancellation",
          externalOrderId: orderId,
          externalLineId: l.lineId,
          quantity: l.quantity,
          occurredAt: r.at,
        });
      }
    }
  }
  return out;
}

function restRefund(raw: unknown, now: string): { at: string; lines: RefundLine[] } | null {
  const r = RestRefund.safeParse(raw);
  if (!r.success) return null;
  return {
    at: iso(r.data.created_at, now),
    lines: r.data.refund_line_items.map((l) => ({
      lineId: l.line_item_id,
      quantity: l.quantity,
      restockType: l.restock_type ?? "no_restock",
    })),
  };
}

/**
 * A webhook's order (orders/create, orders/cancelled). Null when only the API can tell where the order
 * came from (another app placed it): the ingest job then fetches it through `pullOrder`.
 */
export function restOrderToInbound(raw: unknown, now: Date): NormalisedInbound[] | null {
  const parsed = RestOrder.safeParse(raw);
  if (!parsed.success) return [];
  const o = parsed.data;
  const source = (o.source_name ?? "web").toLowerCase();
  if (COUNTED_ELSEWHERE.test(source)) return [];
  if (!OWN_SOURCES.has(source)) return null;
  const at = now.toISOString();
  const lines: Line[] = o.line_items.map((l) => ({
    id: l.id,
    productId: l.product_id ?? "",
    variantId: l.variant_id ?? "",
    quantity: l.quantity,
    priceMinor: toMinor(l.price),
    giftCard: l.gift_card === true,
  }));
  const refunds = o.refunds.map((r) => restRefund(r, at)).filter((r): r is NonNullable<typeof r> => r !== null);
  return inboundOf(o.id, iso(o.created_at, at), lines, refunds);
}

/** A refunds/create webhook: only its restocked lines matter. */
export function restRefundToInbound(raw: unknown, now: Date): NormalisedInbound[] {
  const parsed = RestRefund.safeParse(raw);
  if (!parsed.success || !parsed.data.order_id) return [];
  const r = restRefund(raw, now.toISOString());
  return r ? refundInbound(parsed.data.order_id, [r]) : [];
}

const ORDER_FIELDS = `
  id createdAt updatedAt cancelledAt sourceName
  channelInformation { channelDefinition { handle channelName } app { title } }
  lineItems(first: 25) {
    nodes { id quantity isGiftCard variant { id } product { id } originalUnitPriceSet { shopMoney { amount } } }
  }
  refunds(first: 5) {
    id createdAt
    refundLineItems(first: 25) { nodes { quantity restockType lineItem { id } } }
  }`;

const GqlOrder = z
  .object({
    id: z.string(),
    createdAt: z.string().nullish(),
    updatedAt: z.string().nullish(),
    sourceName: z.string().nullish(),
    channelInformation: z
      .object({
        channelDefinition: z
          .object({ handle: z.string().nullish(), channelName: z.string().nullish() })
          .passthrough()
          .nullish(),
        app: z.object({ title: z.string().nullish() }).passthrough().nullish(),
      })
      .passthrough()
      .nullish(),
    lineItems: z
      .object({
        nodes: z.array(
          z
            .object({
              id: z.string(),
              quantity: z.coerce.number().int(),
              isGiftCard: z.boolean().nullish(),
              variant: z.object({ id: z.string() }).passthrough().nullish(),
              product: z.object({ id: z.string() }).passthrough().nullish(),
              originalUnitPriceSet: z
                .object({ shopMoney: z.object({ amount: z.union([z.string(), z.number()]) }).passthrough() })
                .passthrough()
                .nullish(),
            })
            .passthrough(),
        ),
      })
      .passthrough(),
    refunds: z
      .array(
        z
          .object({
            createdAt: z.string().nullish(),
            refundLineItems: z
              .object({
                nodes: z.array(
                  z
                    .object({
                      quantity: z.coerce.number().int(),
                      restockType: z.string().nullish(),
                      lineItem: z.object({ id: z.string() }).passthrough(),
                    })
                    .passthrough(),
                ),
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .nullish(),
  })
  .passthrough();

/** An order read through the API. Here the order's channel is known, so nothing is left to fetch. */
export function gqlOrderToInbound(raw: unknown, now: Date): NormalisedInbound[] {
  const parsed = GqlOrder.safeParse(raw);
  if (!parsed.success) return [];
  const o = parsed.data;
  const channel = o.channelInformation;
  const where = [
    o.sourceName,
    channel?.channelDefinition?.handle,
    channel?.channelDefinition?.channelName,
    channel?.app?.title,
  ]
    .filter(Boolean)
    .join(" ");
  if (COUNTED_ELSEWHERE.test(where)) return [];
  const at = now.toISOString();
  const lines: Line[] = o.lineItems.nodes.map((l) => ({
    id: numericId(l.id),
    productId: numericId(l.product?.id),
    variantId: numericId(l.variant?.id),
    quantity: l.quantity,
    priceMinor: toMinor(l.originalUnitPriceSet?.shopMoney.amount),
    giftCard: l.isGiftCard === true,
  }));
  const refunds = (o.refunds ?? []).map((r) => ({
    at: iso(r.createdAt, at),
    lines: r.refundLineItems.nodes.map((l) => ({
      lineId: numericId(l.lineItem.id),
      quantity: l.quantity,
      restockType: l.restockType ?? "NO_RESTOCK",
    })),
  }));
  return inboundOf(numericId(o.id), iso(o.createdAt, at), lines, refunds);
}

export async function getOrder(
  cfg: ShopifyConfig,
  shop: string,
  token: string,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await graphql<{ order?: unknown }>(
    cfg,
    shop,
    token,
    `query Order($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`,
    { id: gid("Order", orderId) },
    "order lookup",
  );
  if (res.kind !== "ok") return res;
  return {
    kind: "ok",
    value: res.value.order ? gqlOrderToInbound(res.value.order, cfg.now ? cfg.now() : new Date()) : [],
  };
}

/** Orders changed since a point in time, oldest change first. Five a page keeps each query's cost low. */
export async function pullOrders(
  cfg: ShopifyConfig,
  shop: string,
  token: string,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const res = await graphql<{
    orders?: { nodes?: unknown[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } };
  }>(
    cfg,
    shop,
    token,
    `query Orders($q: String!, $after: String) {
      orders(first: 5, after: $after, sortKey: UPDATED_AT, query: $q) {
        pageInfo { hasNextPage endCursor }
        nodes { ${ORDER_FIELDS} }
      }
    }`,
    { q: `updated_at:>='${new Date(sinceIso).toISOString()}'`, after: cursor ?? null },
    "order search",
  );
  if (res.kind !== "ok") return res;
  const now = cfg.now ? cfg.now() : new Date();
  const items = (res.value.orders?.nodes ?? []).flatMap((o) => gqlOrderToInbound(o, now));
  const info = res.value.orders?.pageInfo;
  const next = info?.hasNextPage ? (info.endCursor ?? undefined) : undefined;
  return { kind: "ok", value: next ? { items, nextCursor: next } : { items } };
}
