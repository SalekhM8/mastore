import { type ResolvedClient, resolveClient } from "./clients";
import { issuer } from "./metadata";

export interface AuthorizeParams {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  scope?: string;
  resource?: string;
}

export const AUTHORIZE_KEYS = [
  "client_id",
  "redirect_uri",
  "response_type",
  "code_challenge",
  "code_challenge_method",
  "state",
  "scope",
  "resource",
] as const;

export type AuthorizeCheck =
  | { ok: true; client: ResolvedClient; redirectUri: string; challenge: string }
  /** Shown on our page: the client or its redirect URI cannot be trusted, so we never redirect. */
  | { ok: false; message: string }
  /** Sent back to the client's redirect URI, which is known good. */
  | { ok: false; redirect: string };

/** Where to send the browser back to, with OAuth's error or code parameters. */
export function backTo(redirectUri: string, params: Record<string, string | undefined>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  u.searchParams.set("iss", issuer());
  return u.toString();
}

export async function checkAuthorize(secret: string, p: AuthorizeParams): Promise<AuthorizeCheck> {
  const client = await resolveClient(secret, p.client_id);
  if (!client)
    return { ok: false, message: "This app is not registered with Mastore. Try adding the connector again." };
  // With one registered redirect URI the parameter may be left out (RFC 6749 3.1.2.3).
  const redirectUri = p.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return { ok: false, message: "This app asked to return somewhere it did not register. Nothing was shared." };
  }
  const err = (error: string, description: string) => ({
    ok: false as const,
    redirect: backTo(redirectUri, { error, error_description: description, state: p.state }),
  });
  if (p.response_type !== "code") return err("unsupported_response_type", "Only response_type=code is supported.");
  if (p.code_challenge_method !== "S256" || !p.code_challenge || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge)) {
    return err("invalid_request", "PKCE with S256 is required.");
  }
  if (p.resource && !p.resource.startsWith(issuer())) return err("invalid_target", "Unknown resource.");
  return { ok: true, client, redirectUri, challenge: p.code_challenge };
}
