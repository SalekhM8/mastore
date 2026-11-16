import type { PushResult } from "@/domain/channels/types";
import { API, type WixConfig } from "./config";

/**
 * Wix access tokens last four hours and are minted from the app's own id and secret plus the site's
 * instance id. They are sent bare in the Authorization header: Wix's examples carry no "Bearer".
 */

export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

export function fetcher(cfg: WixConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

export function nowOf(cfg: WixConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

export async function exchange(
  cfg: WixConfig,
  url: string,
  init: RequestInit,
): Promise<{ kind: "ok"; value: Exchange } | Failure> {
  try {
    const res = await fetcher(cfg)(url, { ...init, signal: init.signal ?? AbortSignal.timeout(25_000) });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { kind: "ok", value: { status: res.status, headers: res.headers, text, json } };
  } catch (e) {
    return { kind: "retryable", message: `Wix request failed: ${e instanceof Error ? e.message : "network error"}` };
  }
}

export function retryAfterMs(headers: Headers, fallbackMs = 60_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : fallbackMs;
}

/** Wix's error body: a message, and an application code under details. */
export function errorOf(json: unknown): { message: string | null; code: string | null } {
  if (!json || typeof json !== "object") return { message: null, code: null };
  const j = json as Record<string, unknown>;
  const details = (j.details ?? {}) as Record<string, unknown>;
  const app = (details.applicationError ?? {}) as Record<string, unknown>;
  const message =
    (typeof app.description === "string" && app.description) ||
    (typeof j.message === "string" && j.message) ||
    (typeof j.error_description === "string" && j.error_description) ||
    null;
  const code = (typeof app.code === "string" && app.code) || (typeof j.error === "string" && j.error) || null;
  return { message: message || null, code: code || null };
}

/** Maps a non-2xx Wix response to the error taxonomy. */
export function classify(x: Exchange, context: string): Failure {
  const { message, code } = errorOf(x.json);
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  // A token minted a moment ago and still refused means the site removed Mastore.
  if (x.status === 401)
    return { kind: "auth_revoked", message: message ?? "Wix no longer accepts Mastore on this site." };
  if (x.status >= 500) return { kind: "retryable", message: `Wix returned ${x.status} for ${context}` };
  // 409 is two different things: a write made against an older copy (try again), or a clash the
  // seller has to settle, like a SKU or barcode another product already uses.
  if (x.status === 409 && !/already_exist/i.test(code ?? "")) {
    return { kind: "retryable", message: `Wix reported a conflicting change during ${context}` };
  }
  if (x.status === 404) {
    return {
      kind: "terminal",
      code: "wix.not_found",
      messageForSeller: "Wix could not find this product. It may have been deleted on Wix.",
    };
  }
  if (x.status === 403) {
    return {
      kind: "terminal",
      code: "wix.forbidden",
      messageForSeller:
        "Wix refused this because Mastore is missing a permission on your site. Open Mastore in your Wix dashboard's Manage Apps page and accept the updated permissions, then try again.",
    };
  }
  return {
    kind: "terminal",
    code: `wix.${(code ?? `http_${x.status}`).toLowerCase()}`,
    messageForSeller: message ? `Wix rejected the ${context}: ${message}` : `Wix rejected the ${context}.`,
  };
}

export function headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: token, Accept: "application/json", ...extra };
}

export function jsonHeaders(token: string): Record<string, string> {
  return headers(token, { "Content-Type": "application/json" });
}

export function apiUrl(path: string): string {
  return `${API}${path}`;
}

/** Wix prices are decimal strings (or numbers) in pounds. */
export function toMinor(value: string | number | null | undefined): number {
  if (value === undefined || value === null || value === "") return 0;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function toMajor(minor: number): string {
  return (minor / 100).toFixed(2);
}

export async function getJson(
  cfg: WixConfig,
  token: string,
  path: string,
  context: string,
): Promise<PushResult<unknown>> {
  const res = await exchange(cfg, apiUrl(path), { method: "GET", headers: headers(token) });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, context);
  return { kind: "ok", value: res.value.json };
}

export async function sendJson(
  cfg: WixConfig,
  token: string,
  method: "POST" | "PATCH" | "DELETE" | "PUT",
  path: string,
  body: unknown,
  context: string,
): Promise<PushResult<unknown>> {
  const res = await exchange(cfg, apiUrl(path), {
    method,
    headers: jsonHeaders(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.kind !== "ok") return res;
  if (res.value.status < 200 || res.value.status >= 300) return classify(res.value, context);
  return { kind: "ok", value: res.value.json };
}
