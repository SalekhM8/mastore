import { createHash, createHmac } from "node:crypto";
import type { CredentialBundle, PushResult, WorkspaceId } from "@/domain/channels/types";
import { CONSENT_URL, type DepopConfig, SCOPES } from "./config";
import { apiUrl, classify, exchange, headers } from "./http";
import { OAuthError, SellerDetails, TokenResponse } from "./schemas";

function now(cfg: DepopConfig): Date {
  return cfg.now ? cfg.now() : new Date();
}

/** PKCE without storage: the verifier is an HMAC of the signed, single-use state. 43 base64url chars. */
export function codeVerifier(cfg: DepopConfig, state: string): string {
  return createHmac("sha256", cfg.pkceSecret).update(`depop-pkce:${state}`).digest("base64url");
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Depop's consent page. Scopes are joined with `+`, which URLSearchParams would escape, so the query is built by hand. */
export function buildAuthorizeUrl(
  cfg: DepopConfig,
  input: { workspaceId: WorkspaceId; state: string; redirectUri: string },
): URL {
  const q = [
    ["response_type", "code"],
    ["client_id", cfg.clientId],
    ["redirect_uri", input.redirectUri],
    ["state", input.state],
    ["scope", SCOPES.join("+")],
    ["code_challenge", codeChallenge(codeVerifier(cfg, input.state))],
    ["code_challenge_method", "S256"],
  ]
    .map(([k, v]) => `${k}=${encodeURIComponent(v ?? "")}`)
    .join("&");
  return new URL(`${CONSENT_URL}?${q}`);
}

async function tokenCall(cfg: DepopConfig, form: URLSearchParams): Promise<PushResult<CredentialBundle>> {
  form.set("client_id", cfg.clientId);
  form.set("client_secret", cfg.clientSecret);
  const res = await exchange(cfg, apiUrl(cfg, "/api/v1/oauth2/access-token/"), {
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
        code: "depop.token.shape",
        messageForSeller: "Depop returned an unexpected token response.",
      };
    }
    const t = parsed.data;
    return {
      kind: "ok",
      value: {
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        expiresAt: new Date(now(cfg).getTime() + t.expires_in * 1000).toISOString(),
        scopes: [...SCOPES],
      },
    };
  }
  const err = OAuthError.safeParse(x.json);
  const code = err.success ? err.data.error : "invalid_request";
  if (x.status === 400 || x.status === 401) {
    if (/invalid_grant|invalid_refresh_token|invalid_client|unauthorized/i.test(code) || x.status === 401) {
      return { kind: "auth_revoked", message: `Depop rejected the grant (${code}).` };
    }
    return {
      kind: "terminal",
      code: `depop.oauth.${code}`,
      messageForSeller: err.success ? (err.data.message ?? code) : "Depop rejected the sign-in.",
    };
  }
  return classify(x, "token request");
}

export function exchangeAuthCode(
  cfg: DepopConfig,
  input: { code: string; redirectUri: string; state: string },
): Promise<PushResult<CredentialBundle>> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: codeVerifier(cfg, input.state),
  });
  return tokenCall(cfg, form);
}

/** Every refresh returns a new refresh token and invalidates the old one; the grant still expires a year after consent. */
export async function refreshCredentials(
  cfg: DepopConfig,
  bundle: CredentialBundle,
): Promise<PushResult<CredentialBundle>> {
  if (!bundle.refreshToken) return { kind: "auth_revoked", message: "No refresh token stored for this Depop shop." };
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: bundle.refreshToken });
  const result = await tokenCall(cfg, form);
  if (result.kind !== "ok") return result;
  return { kind: "ok", value: { ...result.value, ...(bundle.extra ? { extra: bundle.extra } : {}) } };
}

export interface SellerIdentity {
  readonly sellerId: string;
  readonly username: string;
  readonly countryCode: string;
}

/** Who the token belongs to. Webhook payloads carry `seller_id`, so it keys the account. */
export async function getSellerIdentity(
  cfg: DepopConfig,
  bundle: CredentialBundle,
): Promise<PushResult<SellerIdentity>> {
  const res = await exchange(cfg, apiUrl(cfg, "/api/v1/shop/"), {
    method: "GET",
    headers: headers(bundle.accessToken),
  });
  if (res.kind !== "ok") return res;
  const x = res.value;
  if (x.status < 200 || x.status >= 300) return classify(x, "identity lookup");
  const parsed = SellerDetails.safeParse(x.json);
  if (!parsed.success) {
    return {
      kind: "terminal",
      code: "depop.identity.shape",
      messageForSeller: "Depop returned an unexpected shop identity.",
    };
  }
  return {
    kind: "ok",
    value: { sellerId: String(parsed.data.id), username: parsed.data.username, countryCode: parsed.data.country_code },
  };
}
