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

/** Up to ten catalogue products for a barcode or for keywords, for the seller to confirm the match. */
export async function searchCatalog(
  cfg: AmazonConfig,
  token: string,
  query: { barcode?: string; keywords?: string },
): Promise<PushResult<CatalogMatch[]>> {
  const q = new URLSearchParams({
    marketplaceIds: UK_MARKETPLACE_ID,
    includedData: "summaries,productTypes",
    pageSize: "10",
  });
  const type = query.barcode ? identifierTypeFor(query.barcode) : null;
  if (query.barcode && type) {
    q.set("identifiers", query.barcode.replace(/[\s-]/g, ""));
    q.set("identifiersType", type);
  } else if (query.keywords?.trim()) {
    q.set("keywords", query.keywords.trim().slice(0, 200));
  } else {
    return { kind: "ok", value: [] };
  }
  const res = await exchange(cfg, apiUrl(cfg, `/catalog/2022-04-01/items?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "catalogue search");
  const parsed = CatalogSearchResults.safeParse(x.json);
  if (!parsed.success) return { kind: "ok", value: [] };
  return {
    kind: "ok",
    value: parsed.data.items.map((item) => {
      const pt = item.productTypes.find((p) => p.marketplaceId === UK_MARKETPLACE_ID) ?? item.productTypes[0];
      const summary = item.summaries.find((s) => s.marketplaceId === UK_MARKETPLACE_ID) ?? item.summaries[0];
      return {
        asin: item.asin,
        productType: pt?.productType ?? "PRODUCT",
        ...(summary?.itemName ? { title: summary.itemName } : {}),
      };
    }),
  };
}

export interface BookFacts {
  readonly title?: string;
  readonly author?: string;
  readonly language?: string;
}

/** "Farooq, Sumiyyah" as written on the cover: "Sumiyyah Farooq". */
function displayName(catalogued: string): string {
  const [last, first] = catalogued.split(",").map((s) => s.trim());
  return first && last ? `${first} ${last}` : catalogued.trim();
}

/**
 * What the book record behind an ISBN says (Amazon's catalogue, from the UK ISBN registry): title,
 * author and language. So a seller never types them for marketplaces that ask (eBay's Author,
 * Book Title, Language). Shapes as Amazon returned them for a real ISBN on 21 Oct 2026.
 */
export async function lookupBook(
  cfg: AmazonConfig,
  token: string,
  isbn: string,
): Promise<PushResult<BookFacts | null>> {
  const q = new URLSearchParams({
    identifiers: isbn.replace(/[\s-]/g, ""),
    identifiersType: "ISBN",
    marketplaceIds: UK_MARKETPLACE_ID,
    includedData: "summaries,attributes",
  });
  const res = await exchange(cfg, apiUrl(cfg, `/catalog/2022-04-01/items?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, "book lookup");
  const item = (
    res.value.json as {
      items?: {
        summaries?: { itemName?: string; contributors?: { role?: { value?: string }; value?: string }[] }[];
        attributes?: { language?: { type?: string; value?: string }[] };
      }[];
    }
  ).items?.[0];
  if (!item) return { kind: "ok", value: null };
  const summary = item.summaries?.[0];
  const author = summary?.contributors?.find((c) => c.role?.value === "author")?.value;
  const lang = (item.attributes?.language ?? []).find((l) => l.type === "published") ?? item.attributes?.language?.[0];
  return {
    kind: "ok",
    value: {
      ...(summary?.itemName ? { title: summary.itemName } : {}),
      ...(author ? { author: displayName(author) } : {}),
      ...(lang?.value ? { language: lang.value.charAt(0).toUpperCase() + lang.value.slice(1) } : {}),
    },
  };
}
