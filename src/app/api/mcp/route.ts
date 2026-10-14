import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { env } from "@/lib/env";
import { preflight } from "@/lib/mcp/metadata";
import { type McpPrincipal, principalFrom } from "@/lib/mcp/session";
import { SCOPE } from "@/lib/mcp/tokens";
import { INSTRUCTIONS, registerTools } from "@/lib/mcp/tools";

/**
 * The Claude and ChatGPT connector: Mastore as an MCP server (Streamable HTTP, stateless). Every
 * request carries a Mastore access token from /oauth/token; the tools act as that seller, in their
 * workspace only. A request without a valid token gets a 401 pointing at the OAuth metadata.
 */

export const maxDuration = 60;

function serve(request: Request): Promise<Response> {
  const extra = request.auth?.extra as { userId?: string; workspaceId?: string } | undefined;
  if (!extra?.userId || !extra.workspaceId || !request.auth) {
    return Promise.resolve(new Response("Unauthorized", { status: 401 }));
  }
  const principal: McpPrincipal = {
    userId: extra.userId,
    workspaceId: extra.workspaceId,
    clientId: request.auth.clientId,
  };
  const handler = createMcpHandler((server) => registerTools(server, () => principal), {
    serverInfo: { name: "Mastore", version: "1.0.0" },
    instructions: INSTRUCTIONS,
  });
  return handler(request);
}

const authed = withMcpAuth(
  serve,
  async (_req, bearer) => {
    const p = await principalFrom(env().OAUTH_STATE_SECRET, bearer, "access");
    if (!p || !bearer) return undefined;
    return {
      token: bearer,
      clientId: p.clientId,
      scopes: [SCOPE],
      expiresAt: p.claims.exp,
      extra: { userId: p.userId, workspaceId: p.workspaceId },
    };
  },
  { required: true, resourceUrl: env().APP_URL.replace(/\/$/, "") },
);

export { authed as GET, authed as POST, authed as DELETE };

export function OPTIONS(): Response {
  return preflight();
}
