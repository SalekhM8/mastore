import { createHmac } from "node:crypto";
import { plainMarketplaceMessage } from "@/domain/channels/messages";
import type { PushResult } from "@/domain/channels/types";
import { endpoints, type TikTokConfig } from "./config";
import { Envelope } from "./schemas";

/**
 * TikTok Shop request signing. Every call carries `app_key`, `timestamp` and (for shop-level
 * endpoints) `shop_cipher` as query parameters, the access token in `x-tts-access-token`, and
 * `sign` = HMAC-SHA256(app_secret, app_secret + path + sorted(key+value) + body + app_secret)
 * in lowercase hex. The body is signed unless the request is multipart. `sign` and
 * `access_token` are never part of the signed string.
 */

export interface Exchange {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
  readonly json: unknown;
}

export type Failure = Exclude<PushResult, { kind: "ok" }>;

/** Endpoints that reject `shop_cipher`. Mirrors the list every SDK carries. */
const NO_CIPHER = [
  /^\/product\/\d{6}\/(compliance|global_products|files\/upload|images\/upload)/,
  /^\/(authorization|seller)\/\d{6}\//,
];

export function needsCipher(path: string, method: string): boolean {
  if (NO_CIPHER.some((re) => re.test(path))) return false;
  if (method === "POST" && /^\/product\/\d{6}\/brands$/.test(path)) return false;
  return true;
}

export function sign(cfg: TikTokConfig, path: string, query: Readonly<Record<string, string>>, body: string): string {
  const sorted = Object.keys(query)
    .filter((k) => k !== "sign" && k !== "access_token" && query[k] !== "")
    .sort()
    .map((k) => `${k}${query[k]}`)
    .join("");
  const message = `${cfg.appSecret}${path}${sorted}${body}${cfg.appSecret}`;
  return createHmac("sha256", cfg.appSecret).update(message).digest("hex");
}

export function fetcher(cfg: TikTokConfig): typeof fetch {
  return cfg.fetch ?? fetch;
}

export interface CallInput {
  readonly method: "GET" | "POST" | "PUT" | "DELETE";
  readonly path: string;
  readonly token: string;
  readonly shopCipher?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly json?: unknown;
  readonly multipart?: FormData;
}

/** One signed exchange. Transport failures become `retryable`. Never throws. */
export async function call(cfg: TikTokConfig, input: CallInput): Promise<{ kind: "ok"; value: Exchange } | Failure> {
  const timestamp = Math.floor((cfg.now ? cfg.now() : new Date()).getTime() / 1000);
  const query: Record<string, string> = { ...(input.query ?? {}), app_key: cfg.appKey, timestamp: String(timestamp) };
  if (input.shopCipher && needsCipher(input.path, input.method)) query.shop_cipher = input.shopCipher;
  const body = input.json !== undefined ? JSON.stringify(input.json) : "";
  query.sign = sign(cfg, input.path, query, input.multipart ? "" : body);
  const url = `${endpoints(cfg).api}${input.path}?${new URLSearchParams(query)}`;
  const headers: Record<string, string> = { "x-tts-access-token": input.token, Accept: "application/json" };
  const init: RequestInit = { method: input.method, headers };
  if (input.multipart) init.body = input.multipart;
  else {
    headers["Content-Type"] = "application/json";
    if (body) init.body = body;
  }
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
    return {
      kind: "retryable",
      message: `TikTok Shop request failed: ${e instanceof Error ? e.message : "network error"}`,
    };
  }
}

export function retryAfterMs(headers: Headers, fallbackMs = 3_000): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : fallbackMs;
}

/**
 * TikTok reports business failures as `code !== 0` in a 200 body. Callers pass the exchange here
 * and get either the `data` object or a mapped failure.
 */
export function unwrap(x: Exchange, context: string): { kind: "ok"; value: unknown } | Failure {
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: retryAfterMs(x.headers) };
  // 105005: the app lacks a permission (scope) for this endpoint. The token is fine; the app needs the scope
  // added in Partner Center and the shop reconnected. Not a revoked login, so the account is not flagged.
  const scope = (x.json as { code?: number; message?: string } | undefined) ?? {};
  if (scope.code === 105005 || /not been granted any access scope/i.test(scope.message ?? "")) {
    return {
      kind: "terminal",
      code: "tiktok.scope_missing",
      messageForSeller: `Mastore's TikTok app is missing a permission for ${context}. It is being added; reconnect TikTok Shop once it is, then publish again.`,
    };
  }
  if (x.status === 401) return { kind: "auth_revoked", message: "TikTok Shop no longer accepts this shop's token." };
  if (x.status >= 500) return { kind: "retryable", message: `TikTok Shop returned ${x.status} for ${context}` };
  const env = Envelope.safeParse(x.json);
  if (!env.success) {
    if (x.status >= 200 && x.status < 300)
      return {
        kind: "terminal",
        code: "tiktok.shape",
        messageForSeller: `TikTok Shop returned an unexpected ${context} response.`,
      };
    return {
      kind: "terminal",
      code: `tiktok.http_${x.status}`,
      messageForSeller: `TikTok Shop rejected the ${context}.`,
    };
  }
  const { code, message } = env.data;
  if (code === 0) return { kind: "ok", value: env.data.data };
  if (/token|unauthori[sz]ed|not authorized|deauthori[sz]|expired/i.test(message) || x.status === 403) {
    return { kind: "auth_revoked", message: `TikTok Shop rejected the shop's authorisation (${code}): ${message}` };
  }
  if (/too many|rate limit|frequency|quota/i.test(message)) return { kind: "rate_limited", retryAfterMs: 3_000 };
  if (/not (found|exist)|does not exist/i.test(message)) {
    return { kind: "terminal", code: "tiktok.not_found", messageForSeller: message };
  }
  return {
    kind: "terminal",
    code: `tiktok.${code}`,
    messageForSeller: plainMarketplaceMessage(message) || `TikTok Shop rejected the ${context}.`,
  };
}
