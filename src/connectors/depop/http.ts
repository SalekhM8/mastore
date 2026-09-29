import type { PushResult } from "@/domain/channels/types";
import { apiBase, type DepopConfig } from "./config";
import { ErrorBody } from "./schemas";

/** One HTTP exchange, already read. `json` is undefined when the body is not JSON. */
export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export function fetcher(cfg: DepopConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

/** Runs a request and turns transport failures into `retryable`. Never throws. */
export async function exchange(
  cfg: DepopConfig,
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
    return { kind: "retryable", message: `Depop request failed: ${e instanceof Error ? e.message : "network error"}` };
  }
}

export function retryAfterMs(headers: Headers, fallbackMs = 5_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : fallbackMs;
}

interface ErrorDetail {
  readonly code: string;
  readonly message: string;
}

export function errorDetail(json: unknown): ErrorDetail | null {
  const parsed = ErrorBody.safeParse(json);
  if (!parsed.success) return null;
  const first = parsed.data.errors?.[0];
  if (first) return { code: first.code, message: first.message };
  if (parsed.data.error) return { code: parsed.data.error, message: parsed.data.message ?? parsed.data.error };
  return null;
}

/** Maps a non-2xx Depop response to the error taxonomy using its documented error codes. */
export function classify(x: Exchange, context: string): Failure {
  const err = errorDetail(x.json);
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  if (x.status === 401 || err?.code === "unauthorized" || err?.code === "partner_access_denied") {
    return { kind: "auth_revoked", message: err?.message ?? "Depop no longer accepts this shop's token." };
  }
  if (x.status === 503 || x.status === 502 || x.status === 500 || x.status === 504) {
    return { kind: "retryable", message: `Depop returned ${x.status} for ${context}` };
  }
  if (x.status === 404 || err?.code === "product_not_found") {
    return {
      kind: "terminal",
      code: "depop.not_found",
      messageForSeller: err?.message ?? "Depop could not find this listing. It may have been deleted.",
    };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: `depop.${err?.code ?? "forbidden"}`,
      messageForSeller:
        err?.message ?? "Depop refused this request. Reconnect the shop so Mastore has the permissions it needs.",
    };
  }
  return {
    kind: "terminal",
    code: `depop.${err?.code ?? `http_${x.status}`}`,
    messageForSeller: err?.message ?? `Depop rejected the ${context}.`,
  };
}

export function headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: "application/json", ...extra };
}

export function jsonHeaders(token: string): Record<string, string> {
  return headers(token, { "Content-Type": "application/json" });
}

export function apiUrl(cfg: DepopConfig, path: string): string {
  return `${apiBase(cfg)}${path}`;
}

/** Depop prices are decimal strings with up to two places. */
export function toMinor(value: string | number | undefined | null): number {
  if (value === undefined || value === null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function toDecimal(minor: number): string {
  return (minor / 100).toFixed(2);
}
