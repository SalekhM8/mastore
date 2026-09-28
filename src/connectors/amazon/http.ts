import type { PushResult } from "@/domain/channels/types";
import { type AmazonConfig, endpoints } from "./config";
import { ErrorBody } from "./schemas";

/** One HTTP exchange, already read. `json` is undefined when the body is not JSON. */
export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export function fetcher(cfg: AmazonConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

/** Runs a request and turns transport failures into `retryable`. Never throws. */
export async function exchange(
  cfg: AmazonConfig,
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
    return { kind: "retryable", message: `Amazon request failed: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/** Amazon rarely sends Retry-After on 429; its documented limits are per second, so wait a couple. */
export function retryAfterMs(headers: Headers, fallbackMs = 2_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : fallbackMs;
}

export function sellerMessageFromErrors(json: unknown, fallback: string): string {
  const parsed = ErrorBody.safeParse(json);
  if (!parsed.success || parsed.data.errors.length === 0) return fallback;
  const first = parsed.data.errors[0];
  if (!first) return fallback;
  return first.details ? `${first.message} ${first.details}` : first.message;
}

function errorCodes(json: unknown): string[] {
  const parsed = ErrorBody.safeParse(json);
  return parsed.success ? parsed.data.errors.map((e) => e.code) : [];
}

/**
 * Maps a non-2xx SP-API response to the error taxonomy. Callers handle 2xx themselves because the
 * Listings Items API returns 200 with `status: INVALID` and a list of issues.
 */
export function classify(x: Exchange, context: string): Failure {
  const codes = errorCodes(x.json);
  if (x.status === 429 || codes.includes("QuotaExceeded")) {
    return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  }
  if (x.status === 401 || (x.status === 403 && codes.includes("Unauthorized"))) {
    return { kind: "auth_revoked", message: "Amazon no longer accepts this account's token." };
  }
  if (x.status >= 500) return { kind: "retryable", message: `Amazon returned ${x.status} for ${context}` };
  if (x.status === 404) {
    return {
      kind: "terminal",
      code: "amazon.not_found",
      messageForSeller: sellerMessageFromErrors(
        x.json,
        "Amazon could not find this listing. It may have been removed.",
      ),
    };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: "amazon.forbidden",
      messageForSeller: sellerMessageFromErrors(
        x.json,
        "Amazon refused this request for the connected account. Check the app's roles and the seller's permissions.",
      ),
    };
  }
  return {
    kind: "terminal",
    code: `amazon.http_${x.status}`,
    messageForSeller: sellerMessageFromErrors(x.json, `Amazon rejected the ${context}.`),
  };
}

export function apiHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    "x-amz-access-token": token,
    Accept: "application/json",
    "Content-Type": "application/json",
    ...extra,
  };
}

export function apiUrl(cfg: AmazonConfig, path: string): string {
  return `${endpoints(cfg.env).api}${path}`;
}
