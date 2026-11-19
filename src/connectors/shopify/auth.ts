import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { CredentialBundle, PushResult } from "@/domain/channels/types";
import { normaliseShop, SCOPES, type ShopifyConfig } from "./config";
import { exchange, nowOf } from "./http";

/**
 * Installing and signing in: Shopify's authorization code grant. The seller is sent to their store's
 * own authorize page; Shopify sends them back with a code, the store's domain, our state and an HMAC
 * of the whole query. The HMAC and the domain are checked before the code is exchanged, because a
 * query string can be typed by anyone.
 *
 * Tokens are Shopify's expiring offline tokens (`expiring=1`): required for new public apps. The
 * access token lasts an hour; each refresh returns a new refresh token, which replaces the old one.
 */

const TokenResponse = z.object({
  access_token: z.string().min(1),
  scope: z.string().optional(),
  expires_in: z.coerce.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  refresh_token_expires_in: z.coerce.number().positive().optional(),
});

/** Where "Connect Shopify" sends the seller. */
export function authorizeUrl(cfg: ShopifyConfig, input: { shop: string; state: string; redirectUri: string }): URL {
  const url = new URL(`https://${input.shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", cfg.apiKey);
  url.searchParams.set("scope", SCOPES.join(","));
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  return url;
}

/**
 * True when Shopify signed this query: every parameter except `hmac`, sorted by name, joined as
 * `name=value` with "&", HMAC-SHA256 with the app secret, hex.
 */
export function queryHmacValid(params: Readonly<Record<string, string>>, apiSecret: string): boolean {
  const given = params.hmac;
  if (!given || !/^[0-9a-f]{64}$/i.test(given)) return false;
  const message = Object.keys(params)
    .filter((k) => k !== "hmac" && k !== "signature")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  const expected = createHmac("sha256", apiSecret).update(message).digest();
  const got = Buffer.from(given, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** The store a signed callback came from, or null when the query is not Shopify's or names no store. */
export function verifiedShop(params: Readonly<Record<string, string>>, apiSecret: string): string | null {
  if (!queryHmacValid(params, apiSecret)) return null;
  const shop = normaliseShop(params.shop ?? "");
  // The domain must be the exact form Shopify sends, not something normalising happened to rescue.
  return shop && shop === params.shop ? shop : null;
}

function bundleFrom(
  cfg: ShopifyConfig,
  token: z.infer<typeof TokenResponse>,
  extra: Readonly<Record<string, string>>,
  previousRefresh?: string,
): CredentialBundle {
  const now = nowOf(cfg).getTime();
  const refreshToken = token.refresh_token ?? previousRefresh;
  return {
    accessToken: token.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    // A store that granted a non-expiring token (an older install) sends no expiry: it never needs refreshing.
    ...(token.expires_in ? { expiresAt: new Date(now + token.expires_in * 1000).toISOString() } : {}),
    scopes: (token.scope ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    extra: {
      ...extra,
      ...(token.refresh_token_expires_in
        ? { refreshExpiresAt: new Date(now + token.refresh_token_expires_in * 1000).toISOString() }
        : {}),
    },
  };
}

async function tokenCall(
  cfg: ShopifyConfig,
  shop: string,
  form: Record<string, string>,
  context: "install" | "refresh",
): Promise<PushResult<z.infer<typeof TokenResponse>>> {
  const res = await exchange(cfg, `https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status === 429) return { kind: "rate_limited", retryAfterMs: 5_000 };
  if (x.status >= 500) return { kind: "retryable", message: `Shopify token service returned ${x.status}` };
  if (x.status >= 400) {
    return context === "refresh"
      ? {
          kind: "auth_revoked",
          message: "Shopify would not renew Mastore's sign-in to this store. Reconnect it from Marketplaces.",
        }
      : {
          kind: "terminal",
          code: "shopify.install.code",
          messageForSeller: "Shopify did not accept the sign-in. Start again from the Marketplaces page.",
        };
  }
  const parsed = TokenResponse.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "shopify.token.shape",
      messageForSeller: "Shopify returned an unexpected sign-in response.",
    };
  }
  return { kind: "ok", value: parsed.data };
}

/** The code for an expiring offline token. `extra` carries the store's domain from here on. */
export async function exchangeCode(
  cfg: ShopifyConfig,
  shop: string,
  code: string,
): Promise<PushResult<CredentialBundle>> {
  const res = await tokenCall(
    cfg,
    shop,
    { client_id: cfg.apiKey, client_secret: cfg.apiSecret, code, expiring: "1" },
    "install",
  );
  if (res.kind !== "ok") return res;
  return { kind: "ok", value: bundleFrom(cfg, res.value, { shop }) };
}

/** A new access token (and a new refresh token). Everything else in the bundle is kept. */
export async function refresh(cfg: ShopifyConfig, bundle: CredentialBundle): Promise<PushResult<CredentialBundle>> {
  const shop = bundle.extra?.shop;
  if (!shop || !bundle.refreshToken) {
    // A non-expiring token (no refresh token) stays as it is.
    if (shop && !bundle.expiresAt) return { kind: "ok", value: bundle };
    return { kind: "auth_revoked", message: "Mastore's Shopify sign-in has expired. Reconnect it from Marketplaces." };
  }
  const res = await tokenCall(
    cfg,
    shop,
    {
      client_id: cfg.apiKey,
      client_secret: cfg.apiSecret,
      grant_type: "refresh_token",
      refresh_token: bundle.refreshToken,
    },
    "refresh",
  );
  if (res.kind !== "ok") return res;
  const { refreshExpiresAt: _old, ...keep } = bundle.extra ?? {};
  return { kind: "ok", value: bundleFrom(cfg, res.value, keep, bundle.refreshToken) };
}
