import type { CredentialBundle, PushResult, WorkspaceId } from "@/domain/channels/types";
import { type AmazonConfig, endpoints, NOTIFICATIONS_SCOPE, UK_MARKETPLACE_ID } from "./config";
import { apiHeaders, apiUrl, classify, exchange } from "./http";
import { MarketplaceParticipations, OAuthError, TokenResponse } from "./schemas";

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
 * Who the token belongs to. The seller id comes from the OAuth redirect (kept in `extra.sellerId`);
 * marketplace participations confirm the account trades on amazon.co.uk and give the store name.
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
  const res = await exchange(cfg, apiUrl(cfg, "/sellers/v1/marketplaceParticipations"), {
    method: "GET",
    headers: apiHeaders(bundle.accessToken),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "identity lookup");
  const parsed = MarketplaceParticipations.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "amazon.identity.shape",
      messageForSeller: "Amazon returned an unexpected account identity.",
    };
  }
  const uk = parsed.data.payload.find((p) => p.marketplace.id === UK_MARKETPLACE_ID);
  if (uk && !uk.participation.isParticipating) {
    return {
      kind: "terminal",
      code: "amazon.identity.uk_inactive",
      messageForSeller:
        "Amazon says this account is not active on amazon.co.uk right now. Clear the critical actions in Seller Central (account health, deposit method), then connect again.",
    };
  }
  if (!uk) {
    return {
      kind: "terminal",
      code: "amazon.identity.not_uk",
      messageForSeller:
        "This Amazon account does not sell on amazon.co.uk. Mastore supports the UK marketplace only for now.",
    };
  }
  return {
    kind: "ok",
    value: { sellerId, storeName: uk.storeName ?? sellerId, marketplaceId: UK_MARKETPLACE_ID },
  };
}
