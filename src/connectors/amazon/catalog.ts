import type { PushResult } from "@/domain/channels/types";
import { type AmazonConfig, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
import { CatalogSearchResults } from "./schemas";

/** Catalog Items API v2022-04-01: find the ASIN and product type an offer must attach to. */

export interface CatalogMatch {
  readonly asin: string;
  readonly productType: string;
  readonly title?: string;
}

export type IdentifierType = "ASIN" | "EAN" | "UPC" | "ISBN" | "GTIN";

/** A 13-digit code is an EAN, 12 UPC, 10 or 13 starting 978/979 ISBN, 14 GTIN. */
export function identifierTypeFor(barcode: string): IdentifierType | null {
  const digits = barcode.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 14) return "GTIN";
  if (digits.length === 13) return digits.startsWith("978") || digits.startsWith("979") ? "ISBN" : "EAN";
  if (digits.length === 12) return "UPC";
  if (digits.length === 10) return "ISBN";
  return null;
}

export async function findCatalogItem(
  cfg: AmazonConfig,
  token: string,
  identifier: string,
  type: IdentifierType,
): Promise<PushResult<CatalogMatch | null>> {
  const q = new URLSearchParams({
    identifiers: identifier,
    identifiersType: type,
    marketplaceIds: UK_MARKETPLACE_ID,
    includedData: "summaries,productTypes",
    pageSize: "5",
  });
  const res = await exchange(cfg, apiUrl(cfg, `/catalog/2022-04-01/items?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "catalogue search");
  const parsed = CatalogSearchResults.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.catalog.shape",
      messageForSeller: "Amazon returned an unexpected catalogue result.",
    };
  }
  const item = parsed.data.items[0];
  if (!item) return { kind: "ok", value: null };
  const pt = item.productTypes.find((p) => p.marketplaceId === UK_MARKETPLACE_ID) ?? item.productTypes[0];
  const summary = item.summaries.find((s) => s.marketplaceId === UK_MARKETPLACE_ID) ?? item.summaries[0];
  return {
    kind: "ok",
    value: {
      asin: item.asin,
      productType: pt?.productType ?? "PRODUCT",
      ...(summary?.itemName ? { title: summary.itemName } : {}),
    },
  };
}
