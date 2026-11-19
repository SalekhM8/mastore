import type { PushResult } from "@/domain/channels/types";
import { API_VERSION, type ShopifyConfig } from "./config";

/**
 * One GraphQL Admin API call, mapped to the error taxonomy. Shopify answers most failures with 200 and
 * an `errors` list (a throttled query, a bad field); transport failures carry an HTTP status. The token
 * goes in X-Shopify-Access-Token and is never part of a message.
 */

export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export function nowOf(cfg: ShopifyConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

export async function exchange(
  cfg: ShopifyConfig,
  url: string,
  init: RequestInit,
): Promise<{ kind: "ok"; value: Exchange } | Failure> {
  try {
    const res = await (cfg.fetch ?? fetch)(url, { ...init, signal: init.signal ?? AbortSignal.timeout(25_000) });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { kind: "ok", value: { status: res.status, headers: res.headers, json } };
  } catch (e) {
    return { kind: "retryable", message: `Shopify request failed: ${e instanceof Error ? e.name : "network error"}` };
  }
}

function retryAfterMs(headers: Headers, fallbackMs: number): number {
  const secs = Number(headers.get("retry-after"));
  return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : fallbackMs;
}

/** A non-2xx answer from the Admin API. */
export function classifyHttp(x: Exchange, context: string): Failure {
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers, 2_000) };
  if (x.status === 401) {
    return { kind: "auth_revoked", message: "Shopify no longer accepts Mastore on this store. Reconnect it." };
  }
  if (x.status === 402) {
    return {
      kind: "terminal",
      code: "shopify.store_frozen",
      messageForSeller:
        "Shopify has paused this store (an unpaid Shopify bill). Mastore can update it once it is active.",
    };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: "shopify.forbidden",
      messageForSeller:
        "Shopify refused this because Mastore is missing a permission on your store. Reconnect Shopify from Marketplaces and approve the permissions it asks for.",
    };
  }
  if (x.status === 404) {
    return {
      kind: "auth_revoked",
      message: "Shopify could not find this store. It may have been closed or renamed. Reconnect it.",
    };
  }
  if (x.status === 423) {
    return { kind: "terminal", code: "shopify.store_locked", messageForSeller: "Shopify has locked this store." };
  }
  if (x.status >= 500) return { kind: "retryable", message: `Shopify returned ${x.status} for ${context}` };
  return { kind: "terminal", code: `shopify.http_${x.status}`, messageForSeller: `Shopify rejected the ${context}.` };
}

interface GraphQLError {
  message?: string;
  extensions?: { code?: string };
}

/**
 * Runs a query or mutation and returns its `data`. A throttled query waits for the bucket to refill
 * enough for it (Shopify says how full it is); any other top-level error is a mistake in the query
 * or a field the store's plan lacks, which retrying will not fix.
 */
export async function graphql<T = Record<string, unknown>>(
  cfg: ShopifyConfig,
  shop: string,
  token: string,
  query: string,
  variables: Record<string, unknown>,
  context: string,
): Promise<PushResult<T>> {
  const res = await exchange(cfg, `https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classifyHttp(x, context);
  const body = (x.json ?? {}) as {
    data?: T;
    errors?: GraphQLError[] | string;
    extensions?: {
      cost?: { requestedQueryCost?: number; throttleStatus?: { currentlyAvailable?: number; restoreRate?: number } };
    };
  };
  if (body.errors) {
    const errors = Array.isArray(body.errors) ? body.errors : [{ message: String(body.errors) }];
    if (errors.some((e) => e.extensions?.code === "THROTTLED")) {
      const cost = body.extensions?.cost;
      const need = (cost?.requestedQueryCost ?? 100) - (cost?.throttleStatus?.currentlyAvailable ?? 0);
      const rate = cost?.throttleStatus?.restoreRate ?? 50;
      return { kind: "rate_limited", retryAfterMs: Math.max(1_000, Math.ceil((need / rate) * 1000)) };
    }
    if (errors.some((e) => e.extensions?.code === "ACCESS_DENIED")) return classifyHttp({ ...x, status: 403 }, context);
    if (errors.some((e) => e.extensions?.code === "INTERNAL_SERVER_ERROR")) {
      return { kind: "retryable", message: `Shopify had an internal error during ${context}` };
    }
    return {
      kind: "terminal",
      code: "shopify.graphql",
      messageForSeller: `Shopify rejected the ${context}${errors[0]?.message ? `: ${errors[0].message}` : "."}`,
    };
  }
  if (!body.data) return { kind: "retryable", message: `Shopify returned no data for ${context}` };
  return { kind: "ok", value: body.data };
}

export interface UserError {
  readonly field?: readonly string[] | null;
  readonly message: string;
  readonly code?: string | null;
}

/** A mutation's own refusal (`userErrors`), worded for the seller. */
export function userErrorResult(errors: readonly UserError[], context: string): Failure {
  const first = errors[0];
  return {
    kind: "terminal",
    code: `shopify.${(first?.code ?? "user_error").toLowerCase()}`,
    messageForSeller: `Shopify did not accept the ${context}${first?.message ? `: ${first.message}` : "."}`,
  };
}

/** Shopify money is a decimal string in the shop's currency (pounds, checked at connect). */
export function toMinor(value: string | number | null | undefined): number {
  if (value === undefined || value === null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function toMajor(minor: number): string {
  return (minor / 100).toFixed(2);
}
