import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { PushResult } from "@/domain/channels/types";
import type { WooConfig } from "./config";

/**
 * Calls to a seller's own WordPress site. Self-hosted sites vary, so this is defensive:
 *
 * - The address is resolved first and refused if it points inside a private network (the store's
 *   address is typed by the seller, and Mastore's servers must not be aimed at anything internal).
 * - Redirects are never followed: a site that moved is reported, not chased.
 * - The key pair goes in a Basic Authorization header. Some hosts strip that header; WooCommerce's
 *   docs then allow the pair as query parameters, which is tried once and remembered for the store.
 * - Sites without "pretty" permalinks have no /wp-json/ path; ?rest_route= is tried once and remembered.
 * - Security and caching plugins sometimes answer with an HTML page; that is a retry, not a crash.
 *
 * Credentials never appear in a message.
 */

export interface Creds {
  readonly store: string;
  readonly key: string;
  readonly secret: string;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export interface WooResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly json: unknown;
}

export function nowOf(cfg: WooConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

function privateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const a = ip.toLowerCase();
    if (a === "::1" || a === "::") return true;
    if (
      a.startsWith("fc") ||
      a.startsWith("fd") ||
      a.startsWith("fe8") ||
      a.startsWith("fe9") ||
      a.startsWith("fea") ||
      a.startsWith("feb")
    )
      return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    return mapped?.[1] ? privateAddress(mapped[1]) : false;
  }
  const p = ip.split(".").map(Number);
  const [a = 0, b = 0] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

const resolved = new Map<string, { ok: boolean; at: number }>();
const queryAuth = new Set<string>();
const plainRoutes = new Set<string>();

/** For tests: forget what was learned about each store. */
export function resetStoreCache(): void {
  resolved.clear();
  queryAuth.clear();
  plainRoutes.clear();
}

async function publicHost(cfg: WooConfig, host: string): Promise<boolean> {
  const hit = resolved.get(host);
  const now = Date.now();
  if (hit && now - hit.at < 10 * 60_000) return hit.ok;
  let addresses: readonly string[];
  try {
    addresses = cfg.resolve
      ? await cfg.resolve(host)
      : (await lookup(host, { all: true, verbatim: true })).map((r) => r.address);
  } catch {
    return false;
  }
  const ok = addresses.length > 0 && addresses.every((a) => !privateAddress(a));
  resolved.set(host, { ok, at: now });
  return ok;
}

function basic(c: Creds): string {
  return `Basic ${Buffer.from(`${c.key}:${c.secret}`).toString("base64")}`;
}

/** One request to an address on the store, with no credentials (the site's own front door). */
export async function raw(
  cfg: WooConfig,
  url: string,
  init: RequestInit & { timeoutMs?: number },
): Promise<{ kind: "ok"; value: WooResponse } | Failure> {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return { kind: "terminal", code: "woocommerce.address", messageForSeller: "That store address is not valid." };
  }
  if (!(await publicHost(cfg, host))) {
    return {
      kind: "terminal",
      code: "woocommerce.address",
      messageForSeller: "Mastore could not reach that store address. Check it is your shop's public website address.",
    };
  }
  try {
    const res = await (cfg.fetch ?? fetch)(url, {
      ...init,
      redirect: "manual",
      signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 20_000),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text.replace(/^﻿/, "")) : undefined;
    } catch {
      json = undefined;
    }
    return { kind: "ok", value: { status: res.status, headers: res.headers, json } };
  } catch (e) {
    return {
      kind: "retryable",
      message: `WooCommerce store did not answer: ${e instanceof Error ? e.name : "network error"}`,
    };
  }
}

function errorOf(json: unknown): { code: string; message: string } {
  const j = (json ?? {}) as { code?: unknown; message?: unknown };
  return {
    code: typeof j.code === "string" ? j.code : "",
    message: typeof j.message === "string" ? j.message.replace(/<[^>]+>/g, "").slice(0, 300) : "",
  };
}

/** A non-2xx answer from the store's REST API. */
export function classify(x: WooResponse, context: string): Failure {
  const { code, message } = errorOf(x.json);
  if (x.status >= 300 && x.status < 400) {
    return {
      kind: "terminal",
      code: "woocommerce.moved",
      messageForSeller:
        "Your store's address now redirects somewhere else. Reconnect WooCommerce using the address your shop is on now.",
    };
  }
  if (x.status === 429) {
    const secs = Number(x.headers.get("retry-after"));
    return { kind: "rate_limited", retryAfterMs: Number.isFinite(secs) && secs > 0 ? secs * 1000 : 60_000 };
  }
  if (x.status === 401 || (x.status === 403 && /authentication|cannot_view|cannot_edit|cannot_create/.test(code))) {
    return {
      kind: "auth_revoked",
      message:
        "Your WooCommerce store no longer accepts Mastore's key. It may have been revoked. Reconnect WooCommerce.",
    };
  }
  if (x.status === 404) {
    return {
      kind: "terminal",
      code: "woocommerce.not_found",
      messageForSeller: "WooCommerce could not find this product. It may have been deleted on your store.",
    };
  }
  if (x.status >= 500) return { kind: "retryable", message: `WooCommerce store returned ${x.status} for ${context}` };
  return {
    kind: "terminal",
    code: `woocommerce.${code || `http_${x.status}`}`.toLowerCase(),
    messageForSeller: message
      ? `WooCommerce rejected the ${context}: ${message}`
      : `WooCommerce rejected the ${context}.`,
  };
}

function apiUrl(c: Creds, path: string, query: Record<string, string>, withKeys: boolean): string {
  const q = new URLSearchParams(query);
  if (withKeys) {
    q.set("consumer_key", c.key);
    q.set("consumer_secret", c.secret);
  }
  const qs = q.toString();
  if (plainRoutes.has(c.store)) return `${c.store}/?rest_route=/wc/v3${path}${qs ? `&${qs}` : ""}`;
  return `${c.store}/wp-json/wc/v3${path}${qs ? `?${qs}` : ""}`;
}

/**
 * One REST API v3 call. Returns the parsed body and the response headers (paging lives there).
 * A 2xx answer that is not JSON means a plugin got in the way; it is retried later.
 */
export async function api(
  cfg: WooConfig,
  c: Creds,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  context: string,
  opts: { query?: Record<string, string>; body?: unknown; timeoutMs?: number } = {},
): Promise<PushResult<{ json: unknown; headers: Headers }>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const viaQuery = queryAuth.has(c.store);
    const res = await raw(cfg, apiUrl(c, path, opts.query ?? {}, viaQuery), {
      method,
      headers: {
        Accept: "application/json",
        ...(viaQuery ? {} : { Authorization: basic(c) }),
        ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    });
    if (res.kind !== "ok") return res;
    const x = res.value;
    const { code, message } = errorOf(x.json);
    // The host dropped the Authorization header ("Consumer key is missing").
    if (
      x.status === 401 &&
      !viaQuery &&
      (/missing/i.test(message) || code === "woocommerce_rest_authentication_error")
    ) {
      queryAuth.add(c.store);
      continue;
    }
    // No /wp-json/ route on this site (no pretty permalinks): a WordPress 404 page, not a REST answer.
    if (x.status === 404 && x.json === undefined && !plainRoutes.has(c.store)) {
      plainRoutes.add(c.store);
      continue;
    }
    if (x.status < 200 || x.status >= 300) return classify(x, context);
    if (x.json === undefined && method !== "DELETE") {
      return { kind: "retryable", message: `WooCommerce store answered the ${context} with a page instead of data` };
    }
    return { kind: "ok", value: { json: x.json, headers: x.headers } };
  }
  return { kind: "retryable", message: `WooCommerce store did not accept the ${context} request` };
}

/** WooCommerce money is a decimal string in the store's currency (pounds, checked at connect). */
export function toMinor(value: string | number | null | undefined): number {
  if (value === undefined || value === null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function toMajor(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function totalPages(headers: Headers): number {
  const n = Number(headers.get("x-wp-totalpages"));
  return Number.isFinite(n) && n > 0 ? n : 1;
}
