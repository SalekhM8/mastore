import type { CredentialBundle, PushResult, WorkspaceId } from "@/domain/channels/types";
import { endpoints, type TikTokConfig, UK_REGION, V } from "./config";
import { call, fetcher, unwrap } from "./http";
import { Envelope, Shops, TokenData } from "./schemas";

/**
 * TikTok Shop authorisation. The seller approves the app on TikTok's consent page and is sent back
 * with `code` and `state`. The token server is a different host from the API and takes the app
 * secret in the query string; success is `code: 0` in the body, not the HTTP status.
 */

export function buildAuthorizeUrl(cfg: TikTokConfig, input: { workspaceId: WorkspaceId; state: string }): URL {
  const url = new URL(endpoints(cfg).consent);
  url.searchParams.set("state", input.state);
  return url;
}

async function tokenCall(
  cfg: TikTokConfig,
  path: "/token/get" | "/token/refresh",
  params: Record<string, string>,
): Promise<PushResult<CredentialBundle>> {
  const q = new URLSearchParams({ app_key: cfg.appKey, app_secret: cfg.appSecret, ...params });
  let status: number;
  let json: unknown;
  try {
    const res = await fetcher(cfg)(`${endpoints(cfg).auth}${path}?${q}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    status = res.status;
    const text = await res.text();
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
  } catch (e) {
    return {
      kind: "retryable",
      message: `TikTok Shop token request failed: ${e instanceof Error ? e.message : "network"}`,
    };
  }
  if (status >= 500) return { kind: "retryable", message: `TikTok Shop token server returned ${status}` };
  const env = Envelope.safeParse(json);
  if (!env.success) {
    return {
      kind: "terminal",
      code: "tiktok.token.shape",
      messageForSeller: "TikTok Shop returned an unexpected token response.",
    };
  }
  if (env.data.code !== 0) {
    return { kind: "auth_revoked", message: `TikTok Shop rejected the grant (${env.data.code}): ${env.data.message}` };
  }
  const t = TokenData.safeParse(env.data.data);
  if (!t.success) {
    return {
      kind: "terminal",
      code: "tiktok.token.shape",
      messageForSeller: "TikTok Shop returned an unexpected token response.",
    };
  }
  return {
    kind: "ok",
    value: {
      accessToken: t.data.access_token,
      refreshToken: t.data.refresh_token,
      expiresAt: new Date(t.data.access_token_expire_in * 1000).toISOString(),
      scopes: [],
      extra: {
        refreshTokenExpiresAt: new Date(t.data.refresh_token_expire_in * 1000).toISOString(),
        ...(t.data.open_id ? { openId: t.data.open_id } : {}),
        ...(t.data.seller_name ? { sellerName: t.data.seller_name } : {}),
        ...(t.data.seller_base_region ? { sellerRegion: t.data.seller_base_region } : {}),
      },
    },
  };
}

export interface ShopInfo {
  readonly shopId: string;
  readonly shopName: string;
  readonly region: string;
  readonly cipher: string;
}

/** The shops this token may act for. Each carries the cipher every shop-level call needs. */
export async function getShops(cfg: TikTokConfig, token: string): Promise<PushResult<readonly ShopInfo[]>> {
  const res = await call(cfg, { method: "GET", path: `/authorization/${V}/shops`, token });
  if (res.kind !== "ok") return res;
  const data = unwrap(res.value, "shop lookup");
  if (data.kind !== "ok") return data;
  const parsed = Shops.safeParse(data.value);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "tiktok.shops.shape",
      messageForSeller: "TikTok Shop returned an unexpected shop list.",
    };
  }
  return {
    kind: "ok",
    value: parsed.data.shops.map((s) => ({
      shopId: s.id,
      shopName: s.name ?? s.id,
      region: s.region ?? "",
      cipher: s.cipher,
    })),
  };
}

/** Prefer the UK shop; fall back to the first. */
export function pickShop(shops: readonly ShopInfo[]): ShopInfo | null {
  return shops.find((s) => s.region === UK_REGION) ?? shops[0] ?? null;
}

/**
 * Code exchange, then the shop lookup, so the bundle carries the shop id and cipher from the
 * start. Nothing else can find the cipher later without a token, and every call needs it.
 */
export async function exchangeAuthCode(cfg: TikTokConfig, code: string): Promise<PushResult<CredentialBundle>> {
  const bundle = await tokenCall(cfg, "/token/get", { auth_code: code, grant_type: "authorized_code" });
  if (bundle.kind !== "ok") return bundle;
  const shops = await getShops(cfg, bundle.value.accessToken);
  if (shops.kind !== "ok") return shops;
  const shop = pickShop(shops.value);
  if (!shop) {
    return {
      kind: "terminal",
      code: "tiktok.no_shop",
      messageForSeller: "This TikTok account has no shop authorised for Mastore. Authorise the shop and try again.",
    };
  }
  return {
    kind: "ok",
    value: {
      ...bundle.value,
      extra: {
        ...bundle.value.extra,
        shopId: shop.shopId,
        shopCipher: shop.cipher,
        shopName: shop.shopName,
        shopRegion: shop.region,
      },
    },
  };
}

/** Refresh tokens rotate. Everything in `extra` (shop id, cipher) is kept. */
export async function refreshCredentials(
  cfg: TikTokConfig,
  bundle: CredentialBundle,
): Promise<PushResult<CredentialBundle>> {
  if (!bundle.refreshToken) return { kind: "auth_revoked", message: "No refresh token stored for this TikTok shop." };
  const fresh = await tokenCall(cfg, "/token/refresh", {
    refresh_token: bundle.refreshToken,
    grant_type: "refresh_token",
  });
  if (fresh.kind !== "ok") return fresh;
  return { kind: "ok", value: { ...fresh.value, extra: { ...bundle.extra, ...fresh.value.extra } } };
}
