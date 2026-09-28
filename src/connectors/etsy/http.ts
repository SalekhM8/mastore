import type { PushResult } from "@/domain/channels/types";
import { ETSY_API, type EtsyConfig } from "./config";
import { ErrorBody } from "./schemas";

/** One HTTP exchange, already read. `json` is undefined when the body is not JSON. */
export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export function fetcher(cfg: EtsyConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

/** Runs a request and turns transport failures into `retryable`. Never throws. */
export async function exchange(
  cfg: EtsyConfig,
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
    return { kind: "retryable", message: `Etsy request failed: ${e instanceof Error ? e.message : "network error"}` };
  }
}

export function retryAfterMs(headers: Headers, fallbackMs = 5_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : fallbackMs;
}

export function sellerMessage(json: unknown, fallback: string): string {
  const parsed = ErrorBody.safeParse(json);
  return parsed.success && parsed.data.error ? parsed.data.error : fallback;
}

/** Maps a non-2xx Etsy response to the error taxonomy. */
export function classify(x: Exchange, context: string): Failure {
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  if (x.status === 401) return { kind: "auth_revoked", message: "Etsy no longer accepts this account's token." };
  if (x.status >= 500) return { kind: "retryable", message: `Etsy returned ${x.status} for ${context}` };
  if (x.status === 404) {
    return {
      kind: "terminal",
      code: "etsy.not_found",
      messageForSeller: sellerMessage(x.json, "Etsy could not find this listing. It may have been deleted."),
    };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: "etsy.forbidden",
      messageForSeller: sellerMessage(
        x.json,
        "Etsy refused this request. Reconnect the shop so Mastore has the permissions it needs.",
      ),
    };
  }
  return {
    kind: "terminal",
    code: `etsy.http_${x.status}`,
    messageForSeller: sellerMessage(x.json, `Etsy rejected the ${context}.`),
  };
}

function apiKey(cfg: EtsyConfig): string {
  return cfg.sharedSecret ? `${cfg.keystring}:${cfg.sharedSecret}` : cfg.keystring;
}

export function headers(cfg: EtsyConfig, token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { "x-api-key": apiKey(cfg), Authorization: `Bearer ${token}`, Accept: "application/json", ...extra };
}

export function formHeaders(cfg: EtsyConfig, token: string): Record<string, string> {
  return headers(cfg, token, { "Content-Type": "application/x-www-form-urlencoded" });
}

export function jsonHeaders(cfg: EtsyConfig, token: string): Record<string, string> {
  return headers(cfg, token, { "Content-Type": "application/json" });
}

export function apiUrl(path: string): string {
  return `${ETSY_API}${path}`;
}

/** Etsy money is an integer amount with a divisor; we keep pence. */
export function moneyToMinor(m: { amount: number; divisor: number }): number {
  if (!m.divisor) return Number.NaN;
  return Math.round((m.amount / m.divisor) * 100);
}

/** Form bodies: arrays are repeated keys, everything else is stringified. */
export function form(fields: Record<string, string | number | boolean | readonly string[] | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) p.append(k, String(item));
    else p.set(k, String(v));
  }
  return p.toString();
}
