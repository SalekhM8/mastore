import type { PushResult, RemoteListing, RemoteListingRef } from "@/domain/channels/types";
import type { ListingSnapshotValue } from "../contract";
import type { WixConfig } from "./config";
import { getJson, nowOf } from "./http";

/**
 * Wix runs two product systems. Every site is on exactly one: the first catalogue ("V1") or the
 * newer one ("V3"), and calling the wrong one fails. A site can move from V1 to V3 but never back.
 * Everything Mastore does with products goes through the `Catalogue` shape below, implemented once
 * per system in v1.ts and v3.ts, so the rest of the connector never asks which one a site is on.
 */

export type Version = "v1" | "v3";

export interface NewProduct {
  readonly sku: string;
  readonly title: string;
  readonly description: string;
  readonly priceMinor: number;
  readonly quantity: number;
  readonly photoUrls: readonly string[];
  readonly brand?: string;
  readonly barcode?: string;
}

export interface Changes {
  readonly title?: string;
  readonly description?: string;
  readonly priceMinor?: number;
  readonly photoUrls?: readonly string[];
}

export interface Details {
  readonly description?: string;
  readonly photoUrls: readonly string[];
  readonly brand?: string;
  readonly barcode?: string;
}

export interface Catalogue {
  listPage(cursor?: string): Promise<PushResult<{ items: RemoteListing[]; nextCursor?: string }>>;
  getListings(productId: string): Promise<PushResult<RemoteListing[]>>;
  snapshot(productId: string, variantId: string): Promise<PushResult<ListingSnapshotValue>>;
  quantities(ids: readonly { productId: string; variantId: string }[]): Promise<PushResult<Map<string, number>>>;
  setStock(productId: string, variantId: string, quantity: number): Promise<PushResult>;
  setPrice(productId: string, variantId: string, priceMinor: number): Promise<PushResult>;
  update(productId: string, variantId: string, changes: Changes): Promise<PushResult>;
  create(p: NewProduct): Promise<PushResult<RemoteListingRef>>;
  remove(productId: string, variantId: string): Promise<PushResult>;
  details(productId: string, variantId: string): Promise<PushResult<Details>>;
}

const V1_RECHECK_MS = 10 * 60_000;
const versions = new Map<string, { version: Version; at: number }>();

/** For tests: forget which catalogue each site is on. */
export function resetVersionCache(): void {
  versions.clear();
}

/** Forget one site's catalogue: called when a call fails in a way a V1 to V3 move would explain. */
export function forgetVersion(instanceId: string): void {
  versions.delete(instanceId);
}

export const NO_STORE: PushResult<never> = {
  kind: "terminal",
  code: "wix.no_store",
  messageForSeller:
    "This Wix site has no online store. Add Wix Stores to the site in your Wix dashboard, then connect it again.",
};

/** Which catalogue a site is on. V3 is remembered for good; V1 is asked again every ten minutes. */
export async function catalogVersion(cfg: WixConfig, token: string, instanceId: string): Promise<PushResult<Version>> {
  const cached = versions.get(instanceId);
  const now = nowOf(cfg).getTime();
  if (cached && (cached.version === "v3" || now - cached.at < V1_RECHECK_MS))
    return { kind: "ok", value: cached.version };
  const res = await getJson(cfg, token, "/stores/v3/provision/version", "catalogue check");
  if (res.kind !== "ok") return res;
  const v = (res.value as { catalogVersion?: string } | undefined)?.catalogVersion;
  if (v === "STORES_NOT_INSTALLED") return NO_STORE;
  if (v !== "V1_CATALOG" && v !== "V3_CATALOG") {
    return { kind: "retryable", message: "Wix did not say which catalogue this site uses" };
  }
  const version: Version = v === "V3_CATALOG" ? "v3" : "v1";
  versions.set(instanceId, { version, at: now });
  return { kind: "ok", value: version };
}

/** Plain text (as Mastore keeps descriptions) to the simple HTML Wix expects. */
export function textToHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paras = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`);
  return paras.join("");
}

/** Wix product names stop at 80 characters. */
export function wixName(title: string): string {
  const t = title.trim();
  return t.length <= 80 ? t : `${t.slice(0, 79).trimEnd()}…`;
}

/** A variant's listing title: the product's name, then what makes this variant different. */
export function variantTitle(name: string, choices: readonly string[]): string {
  const c = choices.map((x) => x.trim()).filter(Boolean);
  return c.length > 0 ? `${name} - ${c.join(" / ")}` : name;
}

/**
 * Stock for a variant Wix is not counting. Wix only says "in stock" or not, so a variant in stock
 * is shown as 1 (there is at least one) and the seller sets the real count when they check the
 * imported listings. From the first stock update Mastore sends, Wix counts it too.
 */
export function uncounted(inStock: boolean | null | undefined): number {
  return inStock ? 1 : 0;
}
