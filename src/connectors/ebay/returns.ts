import { z } from "zod";
import type { NormalisedInbound, PushResult } from "@/domain/channels/types";
import type { EbayConfig } from "./config";
import { apiUrl, classifyRest, exchange } from "./http";

/**
 * eBay Post-Order API returns. A return opened by a buyer becomes a "return" inbound event; Mastore
 * then asks the seller whether to put the item back on sale. Post-Order takes the OAuth user token
 * with the IAF scheme, not Bearer.
 */

const Search = z.object({
  members: z
    .array(
      z.object({
        returnId: z.string(),
        orderId: z.string().optional(),
        state: z.string().optional(),
        status: z.string().optional(),
        creationInfo: z
          .object({
            item: z
              .object({
                itemId: z.string().optional(),
                transactionId: z.string().optional(),
                returnQuantity: z.number().optional(),
              })
              .optional(),
            reason: z.string().optional(),
            creationDate: z.object({ value: z.string() }).optional(),
          })
          .optional(),
      }),
    )
    .default([]),
  paginationOutput: z.object({ totalPages: z.number().optional() }).optional(),
});

const IGNORED_STATES = /CANCEL/i;

export async function pullReturns(
  cfg: EbayConfig,
  token: string,
  sinceIso: string,
): Promise<PushResult<NormalisedInbound[]>> {
  const out: NormalisedInbound[] = [];
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({
      creation_date_range_from: sinceIso,
      role: "SELLER",
      limit: "200",
      offset: String(page),
    });
    const res = await exchange(cfg, apiUrl(cfg, `/post-order/v2/return/search?${q}`), {
      method: "GET",
      headers: { Authorization: `IAF ${token}`, "X-EBAY-C-MARKETPLACE-ID": "EBAY_GB", Accept: "application/json" },
    });
    if (res.kind !== "ok") return res;
    if (res.value.status < 200 || res.value.status >= 300) return classifyRest(res.value, "returns search");
    const parsed = Search.safeParse(res.value.json);
    if (!parsed.success) break;
    for (const r of parsed.data.members) {
      if (IGNORED_STATES.test(r.state ?? "") || IGNORED_STATES.test(r.status ?? "")) continue;
      const item = r.creationInfo?.item;
      if (!item?.itemId || !item.transactionId) continue;
      out.push({
        type: "return",
        externalOrderId: r.orderId ?? `${item.itemId}-${item.transactionId}`,
        externalLineId: `${item.itemId}-${item.transactionId}`,
        quantity: item.returnQuantity ?? 1,
        occurredAt: r.creationInfo?.creationDate?.value ?? new Date().toISOString(),
        ...(r.creationInfo?.reason ? { reason: r.creationInfo.reason.replace(/_/g, " ").toLowerCase() } : {}),
      });
    }
    if ((parsed.data.paginationOutput?.totalPages ?? 1) <= page) break;
  }
  return { kind: "ok", value: out };
}
