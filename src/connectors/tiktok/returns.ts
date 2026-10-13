import { z } from "zod";
import type { NormalisedInbound, PushResult } from "@/domain/channels/types";
import { type TikTokConfig, V } from "./config";
import { call, unwrap } from "./http";
import type { Shop } from "./products";

/**
 * TikTok Shop returns (Return & Refund API, `POST /return_refund/202309/returns/search`). A buyer's
 * return of the item becomes a "return" inbound event per returned line, and Mastore asks the seller
 * whether to put it back on sale. Each order line is one unit and is named by `order_line_item_id`,
 * the same id the sale was recorded under, so the return finds its product the way the sale did.
 *
 * Only RETURN_AND_REFUND brings an item back. REFUND (refund only) does not, and REPLACEMENT sends the
 * buyer another unit; neither is a return to restock. Requests TikTok or the buyer cancelled or the
 * seller rejected are skipped. Field names from TikTok's published SDK models for 202309.
 */

const ReturnSearch = z.object({
  return_orders: z
    .array(
      z.object({
        return_id: z.string(),
        order_id: z.string(),
        return_type: z.string().optional(),
        return_status: z.string().optional(),
        return_reason_text: z.string().optional(),
        create_time: z.number().optional(),
        return_line_items: z
          .array(z.object({ order_line_item_id: z.string().optional(), return_line_item_id: z.string().optional() }))
          .default([]),
      }),
    )
    .default([]),
  next_page_token: z.string().optional(),
});

const SKIPPED_STATUS = /CANCEL|REJECT/i;

export function returnsToInbound(data: z.infer<typeof ReturnSearch>): NormalisedInbound[] {
  const out: NormalisedInbound[] = [];
  for (const r of data.return_orders) {
    if (r.return_type && r.return_type !== "RETURN_AND_REFUND") continue;
    if (SKIPPED_STATUS.test(r.return_status ?? "")) continue;
    const at = new Date((r.create_time ?? Math.floor(Date.now() / 1000)) * 1000).toISOString();
    for (const line of r.return_line_items) {
      if (!line.order_line_item_id) continue;
      out.push({
        type: "return",
        externalOrderId: r.order_id,
        externalLineId: line.order_line_item_id,
        quantity: 1,
        occurredAt: at,
        ...(r.return_reason_text ? { reason: r.return_reason_text } : {}),
      });
    }
  }
  return out;
}

/** Returns opened since a time, or for given orders. Follows TikTok's page token, at most 20 pages. */
export async function searchReturns(
  cfg: TikTokConfig,
  shop: Shop,
  filter: { sinceIso?: string; orderIds?: readonly string[] },
): Promise<PushResult<NormalisedInbound[]>> {
  const out: NormalisedInbound[] = [];
  let token: string | undefined;
  for (let page = 0; page < 20; page++) {
    const res = await call(cfg, {
      method: "POST",
      path: `/return_refund/${V}/returns/search`,
      token: shop.token,
      shopCipher: shop.cipher,
      query: {
        page_size: "50",
        sort_field: "create_time",
        sort_order: "ASC",
        ...(token ? { page_token: token } : {}),
      },
      json: {
        ...(filter.sinceIso ? { create_time_ge: Math.floor(Date.parse(filter.sinceIso) / 1000) } : {}),
        ...(filter.orderIds?.length ? { order_ids: [...filter.orderIds] } : {}),
      },
    });
    if (res.kind !== "ok") return res;
    const data = unwrap(res.value, "returns search");
    if (data.kind !== "ok") return data;
    const parsed = ReturnSearch.safeParse(data.value ?? {});
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "tiktok.returns.shape",
        messageForSeller: "TikTok Shop returned an unexpected returns page.",
      };
    }
    out.push(...returnsToInbound(parsed.data));
    token = parsed.data.next_page_token || undefined;
    if (!token) break;
  }
  return { kind: "ok", value: out };
}
