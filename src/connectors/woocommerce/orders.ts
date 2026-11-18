import { z } from "zod";
import type { NormalisedInbound, Page, PushResult } from "@/domain/channels/types";
import { listingId, type WooConfig } from "./config";
import { api, type Creds, toMinor, totalPages } from "./http";

/**
 * WooCommerce orders. WooCommerce takes stock when an order reaches "processing", "on-hold" or
 * "completed" (paid, or awaiting a bank transfer), and gives it back when such an order is cancelled.
 * So those three statuses are the sale and "cancelled" is the cancellation; "pending" and "failed"
 * orders never took stock and produce nothing.
 *
 * Refunds are not read: a refund's restock choice is not in the order, and WooCommerce puts restocked
 * units straight back. The regular stock check sees that and Mastore follows it (after pulling this
 * store's orders, so it is never mistaken for a sale).
 *
 * An order carries the buyer's billing and shipping details. The schema below does not read them.
 */

const SALE = new Set(["processing", "on-hold", "completed"]);

/** Orders other tools copied in from marketplaces Mastore already counts at the source. */
const COUNTED_ELSEWHERE = /(ebay|amazon|etsy|tiktok|codisto)/i;

const Id = z.union([z.number(), z.string()]).transform((v) => String(v));

export const Order = z
  .object({
    id: Id,
    status: z.string(),
    created_via: z.string().nullish(),
    date_created_gmt: z.string().nullish(),
    date_modified_gmt: z.string().nullish(),
    line_items: z
      .array(
        z
          .object({
            id: Id,
            product_id: z.coerce.number().nullish(),
            variation_id: z.coerce.number().nullish(),
            quantity: z.coerce.number(),
            price: z.union([z.string(), z.number()]).nullish(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

/** WooCommerce's GMT dates carry no zone marker. */
function gmt(s: string | null | undefined, fallback: string): string {
  if (!s) return fallback;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

export function orderToInbound(raw: unknown, now: Date): NormalisedInbound[] {
  const parsed = Order.safeParse(raw);
  if (!parsed.success) return [];
  const o = parsed.data;
  const status = o.status.toLowerCase();
  if (!SALE.has(status) && status !== "cancelled") return [];
  if (COUNTED_ELSEWHERE.test(o.created_via ?? "")) return [];
  const placedAt = gmt(o.date_created_gmt, now.toISOString());
  const changedAt = gmt(o.date_modified_gmt, placedAt);
  const out: NormalisedInbound[] = [];
  for (const line of o.line_items) {
    const productId = line.product_id ?? 0;
    const quantity = Math.trunc(line.quantity);
    // A line for a product since deleted has product_id 0: not stock Mastore can name.
    if (productId <= 0 || quantity <= 0) continue;
    if (status === "cancelled") {
      out.push({
        type: "cancellation",
        externalOrderId: o.id,
        externalLineId: line.id,
        quantity,
        occurredAt: changedAt,
      });
      continue;
    }
    out.push({
      type: "sale",
      externalOrderId: o.id,
      externalLineId: line.id,
      externalListingId: listingId(productId, line.variation_id || 0),
      quantity,
      unitPrice: { amountMinor: toMinor(line.price), currency: "GBP" },
      occurredAt: placedAt,
    });
  }
  return out;
}

export async function getOrder(
  cfg: WooConfig,
  creds: Creds,
  orderId: string,
): Promise<PushResult<readonly NormalisedInbound[]>> {
  const res = await api(cfg, creds, "GET", `/orders/${encodeURIComponent(orderId)}`, "order lookup");
  if (res.kind === "terminal" && res.code === "woocommerce.not_found") return { kind: "ok", value: [] };
  if (res.kind !== "ok") return res;
  return { kind: "ok", value: orderToInbound(res.value.json, cfg.now ? cfg.now() : new Date()) };
}

/** Orders changed since a point in time, oldest change first. The cursor is the next page. */
export async function pullOrders(
  cfg: WooConfig,
  creds: Creds,
  sinceIso: string,
  cursor?: string,
): Promise<PushResult<Page<NormalisedInbound>>> {
  const page = Math.max(1, Number(cursor ?? "1") || 1);
  const res = await api(cfg, creds, "GET", "/orders", "order search", {
    query: {
      modified_after: new Date(sinceIso).toISOString().replace(/\.\d{3}Z$/, ""),
      dates_are_gmt: "true",
      orderby: "modified",
      order: "asc",
      per_page: "50",
      page: String(page),
    },
  });
  if (res.kind !== "ok") return res;
  const now = cfg.now ? cfg.now() : new Date();
  const items = (Array.isArray(res.value.json) ? res.value.json : []).flatMap((o) => orderToInbound(o, now));
  const more = page < totalPages(res.value.headers);
  return { kind: "ok", value: more ? { items, nextCursor: String(page + 1) } : { items } };
}
