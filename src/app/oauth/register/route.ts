import { env } from "@/lib/env";
import { acceptableRedirect, cleanName } from "@/lib/mcp/clients";
import { json, preflight } from "@/lib/mcp/metadata";
import { clientSecretFor, nowS, SCOPE, signClaims } from "@/lib/mcp/tokens";

/**
 * Dynamic Client Registration (RFC 7591). The client_id handed back is the client's name and redirect
 * URIs, signed; nothing is stored. Public clients (PKCE, no secret) are the default; a client asking
 * for client_secret_post or client_secret_basic gets a secret derived from its id.
 */
export async function POST(request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "Send the registration as JSON." }, 400);
  }
  const uris = Array.isArray(body.redirect_uris)
    ? body.redirect_uris.filter((x): x is string => typeof x === "string")
    : [];
  if (uris.length === 0 || uris.length > 10 || !uris.every(acceptableRedirect)) {
    return json(
      { error: "invalid_redirect_uri", error_description: "redirect_uris must be https URLs (or http on localhost)." },
      400,
    );
  }
  const requested = body.token_endpoint_auth_method;
  const auth =
    requested === "client_secret_post" || requested === "client_secret_basic" ? requested : ("none" as const);
  const name = cleanName(body.client_name, new URL(uris[0] as string).hostname);
  const secret = env().OAUTH_STATE_SECRET;
  const issuedAt = nowS();
  const clientId = signClaims(secret, { k: "client", n: name, r: uris, a: auth, iat: issuedAt });
  return json(
    {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      ...(auth !== "none" ? { client_secret: clientSecretFor(secret, clientId), client_secret_expires_at: 0 } : {}),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: auth,
      scope: SCOPE,
    },
    201,
  );
}

export function OPTIONS(): Response {
  return preflight();
}
