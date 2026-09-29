import type { PushResult } from "@/domain/channels/types";
import { API, type OnBuyConfig } from "./config";
import { ErrorBody, TokenResponse } from "./schemas";

/**
 * OnBuy access tokens last 15 minutes and are bound to the IP address that requested them.
 * Serverless functions do not share an address, so the connector never reuses a stored token: each
 * process requests its own from the seller's keys and caches it in memory for ten minutes.
 */

export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export interface Keys {
  readonly consumerKey: string;
  readonly secretKey: string;
}

const TOKEN_TTL_MS = 10 * 60_000;
const tokens = new Map<string, { token: string; fetchedAt: number }>();

export function fetcher(cfg: OnBuyConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

function now(cfg: OnBuyConfig): number {
  return (cfg.now ? cfg.now() : new Date()).getTime();
}

/** For tests: forget cached tokens. */
export function resetTokenCache(): void {
  tokens.clear();
}

export async function exchange(
  cfg: OnBuyConfig,
  url: string,
  init: RequestInit,
): Promise<{ kind: "ok"; value: Exchange } | Failure> {
  try {
    const res = await fetcher(cfg)(url, init);
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { kind: "ok", value: { status: res.status, headers: res.headers, text, json } };
  } catch (e) {
    return { kind: "retryable", message: `OnBuy request failed: ${e instanceof Error ? e.message : "network error"}` };
  }
}

export async function accessToken(cfg: OnBuyConfig, keys: Keys): Promise<PushResult<string>> {
  const cached = tokens.get(keys.consumerKey);
  if (cached && now(cfg) - cached.fetchedAt < TOKEN_TTL_MS) return { kind: "ok", value: cached.token };
  const form = new URLSearchParams({ secret_key: keys.secretKey, consumer_key: keys.consumerKey });
  const res = await exchange(cfg, `${API}/auth/request-token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status === 401 || x.status === 403) {
    return { kind: "auth_revoked", message: "OnBuy rejected the consumer key and secret key." };
  }
  if (x.status >= 500) return { kind: "retryable", message: `OnBuy token server returned ${x.status}` };
  const parsed = TokenResponse.safeParse(x.json);
  if (x.status < 200 || x.status >= 300 || !parsed.success) {
    return {
      kind: "terminal",
      code: "onbuy.token.shape",
      messageForSeller: "OnBuy returned an unexpected token response.",
    };
  }
  tokens.set(keys.consumerKey, { token: parsed.data.access_token, fetchedAt: now(cfg) });
  return { kind: "ok", value: parsed.data.access_token };
}

export function retryAfterMs(headers: Headers, fallbackMs = 60_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : fallbackMs;
}

export function errorMessage(json: unknown): string | null {
  const parsed = ErrorBody.safeParse(json);
  if (!parsed.success) return null;
  return parsed.data.error?.message ?? parsed.data.message ?? parsed.data.error_message ?? null;
}

/** Maps a non-2xx OnBuy response to the error taxonomy. */
export function classify(x: Exchange, context: string): Failure {
  const msg = errorMessage(x.json);
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  if (x.status === 401) return { kind: "auth_revoked", message: msg ?? "OnBuy no longer accepts this account's keys." };
  if (x.status >= 500) return { kind: "retryable", message: `OnBuy returned ${x.status} for ${context}` };
  if (x.status === 404) {
    return { kind: "terminal", code: "onbuy.not_found", messageForSeller: msg ?? "OnBuy could not find this listing." };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: "onbuy.forbidden",
      messageForSeller: msg ?? "OnBuy refused this request. Check the API permissions on the seller account.",
    };
  }
  return {
    kind: "terminal",
    code: `onbuy.http_${x.status}`,
    messageForSeller: msg ?? `OnBuy rejected the ${context}.`,
  };
}

export function headers(cfg: OnBuyConfig, token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: token,
    Accept: "application/json",
    ...(cfg.providerToken ? { "Provider-Token": cfg.providerToken } : {}),
    ...extra,
  };
}

export function jsonHeaders(cfg: OnBuyConfig, token: string): Record<string, string> {
  return headers(cfg, token, { "Content-Type": "application/json" });
}

export function apiUrl(path: string): string {
  return `${API}${path}`;
}

export function toMinor(value: string | number | null | undefined): number {
  if (value === undefined || value === null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** OnBuy timestamps are "YYYY-MM-DD HH:MM:SS" in UTC. */
export function fromOnBuyDate(s: string | null | undefined): string | null {
  if (!s) return null;
  const iso = `${s.trim().replace(" ", "T")}Z`;
  return Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toISOString();
}

export function toOnBuyDate(iso: string): string {
  return new Date(iso).toISOString().replace("T", " ").slice(0, 19);
}
