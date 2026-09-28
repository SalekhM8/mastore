import { createHash, createHmac } from "node:crypto";
import type { CredentialBundle, PushResult, WorkspaceId } from "@/domain/channels/types";
import { ETSY_CONNECT_URL, ETSY_TOKEN_URL, type EtsyConfig, SCOPES } from "./config";
import { apiUrl, classify, exchange, headers } from "./http";
import { OAuthError, Self, Shop, TokenResponse } from "./schemas";

function now(cfg: EtsyConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

/**
 * PKCE without storage: the verifier is an HMAC of the state under a server secret. The state is
 * itself signed and single-use, so the verifier is unguessable and reproducible in the callback.
 */
export function codeVerifier(cfg: EtsyConfig, state: string): string {
  return createHmac("sha256", cfg.pkceSecret).update(`etsy-pkce:${state}`).digest("base64url");
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function buildAuthorizeUrl(
  cfg: EtsyConfig,
  input: { workspaceId: WorkspaceId; state: string; redirectUri: string },
): URL {
  const url = new URL(ETSY_CONNECT_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", cfg.keystring);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", codeChallenge(codeVerifier(cfg, input.state)));
  url.searchParams.set("code_challenge_method", "S256");
  return url;
}

async function tokenCall(cfg: EtsyConfig, form: URLSearchParams): Promise<PushResult<CredentialBundle>> {
  form.set("client_id", cfg.keystring);
  const res = await exchange(cfg, ETSY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status >= 200 && x.status < 300) {
    const parsed = TokenResponse.safeParse(x.json);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "etsy.token.shape",
        messageForSeller: "Etsy returned an unexpected token response.",
      };
    }
    const t = parsed.data;
    // The access token is "<user_id>.<token>"; the prefix is the Etsy user who granted access.
    const userId = t.access_token.split(".")[0] ?? "";
    return {
      kind: "ok",
      value: {
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        expiresAt: new Date(now(cfg).getTime() + t.expires_in * 1000).toISOString(),
        scopes: t.scope ? t.scope.split(" ") : [...SCOPES],
        extra: { userId, refreshTokenExpiresAt: new Date(now(cfg).getTime() + 90 * 24 * 3600 * 1000).toISOString() },
      },
    };
  }
  const oauthErr = OAuthError.safeParse(x.json);
  const code = oauthErr.success ? oauthErr.data.error : "invalid_request";
  if (x.status === 400 || x.status === 401) {
    if (code === "invalid_grant" || code === "invalid_client" || x.status === 401) {
      return { kind: "auth_revoked", message: `Etsy rejected the grant (${code}).` };
    }
    return {
      kind: "terminal",
      code: `etsy.oauth.${code}`,
      messageForSeller: oauthErr.success ? (oauthErr.data.error_description ?? code) : "Etsy rejected the sign-in.",
    };
  }
  return classify(x, "token request");
}

export function exchangeAuthCode(
  cfg: EtsyConfig,
  input: { code: string; redirectUri: string; state: string },
): Promise<PushResult<CredentialBundle>> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: codeVerifier(cfg, input.state),
  });
  return tokenCall(cfg, form);
}

/** Etsy rotates the refresh token on every refresh; the new one replaces the old. */
export async function refreshCredentials(
  cfg: EtsyConfig,
  bundle: CredentialBundle,
): Promise<PushResult<CredentialBundle>> {
  if (!bundle.refreshToken) return { kind: "auth_revoked", message: "No refresh token stored for this Etsy shop." };
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: bundle.refreshToken });
  const result = await tokenCall(cfg, form);
  if (result.kind !== "ok") return result;
  return { kind: "ok", value: { ...result.value, extra: { ...bundle.extra, ...result.value.extra } } };
}

export interface ShopIdentity {
  readonly shopId: string;
  readonly shopName: string;
  readonly currency: string;
}

/** Who the token belongs to: the user's shop. Webhooks carry `shop_id`, so it keys the account. */
export async function getShopIdentity(cfg: EtsyConfig, bundle: CredentialBundle): Promise<PushResult<ShopIdentity>> {
  const me = await exchange(cfg, apiUrl("/users/me"), { method: "GET", headers: headers(cfg, bundle.accessToken) });
  if (me.kind !== "ok") return me;
  if (me.value.status < 200 || me.value.status >= 300) return classify(me.value, "identity lookup");
  const self = Self.safeParse(me.value.json);
  if (!self.success) {
    return { kind: "terminal", code: "etsy.identity.shape", messageForSeller: "Etsy returned an unexpected identity." };
  }
  const shop = await exchange(cfg, apiUrl(`/shops/${self.data.shop_id}`), {
    method: "GET",
    headers: headers(cfg, bundle.accessToken),
  });
  if (shop.kind !== "ok") return shop;
  if (shop.value.status < 200 || shop.value.status >= 300) return classify(shop.value, "shop lookup");
  const parsed = Shop.safeParse(shop.value.json);
  if (!parsed.success) {
    return { kind: "terminal", code: "etsy.shop.shape", messageForSeller: "Etsy returned an unexpected shop." };
  }
  return {
    kind: "ok",
    value: {
      shopId: String(parsed.data.shop_id),
      shopName: parsed.data.shop_name,
      currency: parsed.data.currency_code ?? "GBP",
    },
  };
}
