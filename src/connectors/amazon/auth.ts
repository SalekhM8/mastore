import type { CredentialBundle, PushResult, WorkspaceId } from "@/domain/channels/types";
import { type AmazonConfig, endpoints, NOTIFICATIONS_SCOPE, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
import { OAuthError, TokenResponse } from "./schemas";

function now(cfg: AmazonConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

/**
 * Seller Central consent page. Amazon ignores redirect_uri here and uses the OAuth Redirect URI
 * registered for the app; `version=beta` is required while the app is in Draft.
 */
export function buildAuthorizeUrl(cfg: AmazonConfig, input: { workspaceId: WorkspaceId; state: string }): URL {
  const url = new URL(endpoints(cfg.env).consent);
  url.searchParams.set("application_id", cfg.appId);
  url.searchParams.set("state", input.state);
  if (cfg.draft) url.searchParams.set("version", "beta");
  return url;
}

async function tokenCall(cfg: AmazonConfig, form: URLSearchParams): Promise<PushResult<CredentialBundle>> {
  form.set("client_id", cfg.clientId);
  form.set("client_secret", cfg.clientSecret);
  const res = await exchange(cfg, endpoints(cfg.env).lwa, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", Accept: "application/json" },
    body: form.toString(),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status >= 200 && x.status < 300) {
    const parsed = TokenResponse.safeParse(x.json);
    if (!parsed.success) {
      return {
        kind: "terminal",
        code: "amazon.token.shape",
        messageForSeller: "Amazon returned an unexpected token response.",
      };
    }
    const t = parsed.data;
    return {
      kind: "ok",
      value: {
        accessToken: t.access_token,
        expiresAt: new Date(now(cfg).getTime() + t.expires_in * 1000).toISOString(),
        scopes: [],
        ...(t.refresh_token ? { refreshToken: t.refresh_token } : {}),
      },
    };
  }
  const oauthErr = OAuthError.safeParse(x.json);
  const code = oauthErr.success ? oauthErr.data.error : "invalid_request";
  if (x.status === 400 || x.status === 401) {
    if (code === "invalid_grant" || code === "invalid_client" || code === "unauthorized_client" || x.status === 401) {
      return { kind: "auth_revoked", message: `Amazon rejected the grant (${code}).` };
    }
    return {
      kind: "terminal",
      code: `amazon.oauth.${code}`,
      messageForSeller: oauthErr.success ? (oauthErr.data.error_description ?? code) : "Amazon rejected the sign-in.",
    };
  }
  return classify(x, "token request");
}

/**
 * Exchange the `spapi_oauth_code` Amazon sent to the redirect URI. Amazon also sends
 * `selling_partner_id`; it is the seller id every Listings call needs, so it rides in `extra`.
 */
export async function exchangeAuthCode(
  cfg: AmazonConfig,
  input: { code: string; redirectUri: string; sellerId?: string },
): Promise<PushResult<CredentialBundle>> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
  });
  const result = await tokenCall(cfg, form);
  if (result.kind !== "ok") return result;
  return {
    kind: "ok",
    value: { ...result.value, ...(input.sellerId ? { extra: { sellerId: input.sellerId } } : {}) },
  };
}

/** LWA refresh tokens do not rotate; keep the one we have and everything in `extra`. */
export async function refreshCredentials(
  cfg: AmazonConfig,
  bundle: CredentialBundle,
): Promise<PushResult<CredentialBundle>> {
  if (!bundle.refreshToken)
    return { kind: "auth_revoked", message: "No refresh token stored for this Amazon account." };
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: bundle.refreshToken });
  const result = await tokenCall(cfg, form);
  if (result.kind !== "ok") return result;
  return {
    kind: "ok",
    value: {
      ...result.value,
      refreshToken: result.value.refreshToken ?? bundle.refreshToken,
      ...(bundle.extra ? { extra: bundle.extra } : {}),
    },
  };
}

/** Grantless application token for the Notifications API destination calls. */
export async function appToken(cfg: AmazonConfig): Promise<PushResult<{ token: string; expiresAt: string }>> {
  const form = new URLSearchParams({ grant_type: "client_credentials", scope: NOTIFICATIONS_SCOPE });
  const result = await tokenCall(cfg, form);
  if (result.kind !== "ok") return result;
  return { kind: "ok", value: { token: result.value.accessToken, expiresAt: result.value.expiresAt ?? "" } };
}

export interface SellerIdentity {
  readonly sellerId: string;
  readonly storeName: string;
  readonly marketplaceId: string;
}

/**
 * Who the token belongs to. The seller id comes from the OAuth redirect (kept in `extra.sellerId`).
 * One listings search on amazon.co.uk proves the token works for that seller on the UK store.
 *
 * Not `/sellers/v1/marketplaceParticipations`: it needs the Selling Partner Insights role, which the
 * app does not have, so on 12 Oct every connection failed with 403 Unauthorized. The Listings Items
 * API needs Product Listing, which the app has. Amazon gives no store name without that role, so the
 * seller id is the display name.
 */
export async function getSellerIdentity(
  cfg: AmazonConfig,
  bundle: CredentialBundle,
): Promise<PushResult<SellerIdentity>> {
  const sellerId = bundle.extra?.sellerId;
  if (!sellerId) {
    return {
      kind: "terminal",
      code: "amazon.identity.no_seller_id",
      messageForSeller: "Amazon did not say which seller account this is. Connect again from the Channels page.",
    };
  }
  const res = await ukListingsProbe(cfg, bundle.accessToken, sellerId);
  if (res.kind !== "ok") return res;
  return { kind: "ok", value: { sellerId, storeName: "amazon.co.uk", marketplaceId: UK_MARKETPLACE_ID } };
}

/** The cheapest call the Product Listing role allows: one listing of this seller on amazon.co.uk. */
export async function ukListingsProbe(cfg: AmazonConfig, token: string, sellerId: string): Promise<PushResult> {
  const q = new URLSearchParams({ marketplaceIds: UK_MARKETPLACE_ID, pageSize: "1" });
  const res = await exchange(cfg, apiUrl(cfg, `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}?${q}`), {
    method: "GET",
    headers: apiHeaders(token),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) {
    const f = classify(x, "account check");
    // Amazon's own words, for diagnosis. The error body never carries the token.
    const detail = `HTTP ${x.status}, request ${x.headers.get("x-amzn-requestid") ?? "?"}: ${x.text.slice(0, 400)}`;
    return f.kind === "terminal"
      ? { ...f, code: `${f.code} | ${detail}` }
      : f.kind === "auth_revoked" || f.kind === "retryable"
        ? { ...f, message: `${f.message} [${detail}]` }
        : f;
  }
  return { kind: "ok", value: undefined };
}
