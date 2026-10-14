import { env } from "@/lib/env";
import { SCOPE } from "./tokens";

/** Public discovery documents for the Claude and ChatGPT connector. */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
};

export function corsHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({ ...CORS, ...extra });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export function issuer(): string {
  return env().APP_URL.replace(/\/$/, "");
}

export function mcpResourceUrl(): string {
  return `${issuer()}/api/mcp`;
}

/** RFC 8414 authorization server metadata. */
export function authorizationServerMetadata(): Record<string, unknown> {
  const iss = issuer();
  return {
    issuer: iss,
    authorization_endpoint: `${iss}/oauth/authorize`,
    token_endpoint: `${iss}/oauth/token`,
    registration_endpoint: `${iss}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${iss}/app/assistants`,
  };
}

/** RFC 9728 protected resource metadata for /api/mcp. */
export function protectedResourceMetadata(): Record<string, unknown> {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "Mastore",
    resource_documentation: `${issuer()}/app/assistants`,
  };
}

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders({ "Content-Type": "application/json", "Cache-Control": "no-store", ...extra }),
  });
}
