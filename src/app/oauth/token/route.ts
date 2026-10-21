import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { resolveClient } from "@/lib/mcp/clients";
import { json, preflight } from "@/lib/mcp/metadata";
import { assistantsAllowed, isMember, issueTokens, principalFrom, tokenGeneration } from "@/lib/mcp/session";
import { clientSecretFor, pkceMatches, readClaims } from "@/lib/mcp/tokens";

function fail(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

async function readForm(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const j = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, String(v)]));
  }
  const text = await request.text();
  return Object.fromEntries(new URLSearchParams(text));
}

/**
 * Token endpoint: an authorization code (with its PKCE verifier) or a refresh token in, a 1-hour
 * access token and a fresh 30-day refresh token out.
 */
export async function POST(request: Request): Promise<Response> {
  const secret = env().OAUTH_STATE_SECRET;
  const form = await readForm(request);
  // Client credentials may come in the body or as HTTP Basic.
  let clientId = form.client_id;
  let clientSecret = form.client_secret;
  const basic = request.headers.get("authorization");
  if (basic?.toLowerCase().startsWith("basic ")) {
    const decoded = Buffer.from(basic.slice(6), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0) {
      clientId = decodeURIComponent(decoded.slice(0, i));
      clientSecret = decodeURIComponent(decoded.slice(i + 1));
    }
  }
  const client = await resolveClient(secret, clientId);
  if (!client) return fail("invalid_client", "Unknown client.", 401);
  if (client.auth !== "none" && !(clientSecret && safeEqual(clientSecret, clientSecretFor(secret, client.clientId)))) {
    return fail("invalid_client", "Client authentication failed.", 401);
  }

  if (form.grant_type === "authorization_code") {
    const code = readClaims(secret, form.code, "code");
    if (!code || code.cid !== client.clientId) return fail("invalid_grant", "The code is invalid or has expired.");
    if (form.redirect_uri !== code.ru) return fail("invalid_grant", "redirect_uri does not match.");
    if (!form.code_verifier || !pkceMatches(form.code_verifier, code.cc)) {
      return fail("invalid_grant", "PKCE verification failed.");
    }
    if (
      (await tokenGeneration(code.w)) !== code.g ||
      !(await isMember(code.w, code.u)) ||
      !(await assistantsAllowed(code.w))
    ) {
      return fail("invalid_grant", "Access was withdrawn. Connect again.");
    }
    return json(
      issueTokens(secret, { clientId: client.clientId, userId: code.u, workspaceId: code.w, generation: code.g }),
    );
  }

  if (form.grant_type === "refresh_token") {
    const p = await principalFrom(secret, form.refresh_token, "refresh");
    if (!p || p.clientId !== client.clientId)
      return fail("invalid_grant", "The refresh token is invalid. Connect again.");
    return json(issueTokens(secret, { ...p, generation: p.claims.g }));
  }

  return fail("unsupported_grant_type", "Use authorization_code or refresh_token.");
}

export function OPTIONS(): Response {
  return preflight();
}
