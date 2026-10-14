import { authorizationServerMetadata, json, preflight } from "@/lib/mcp/metadata";

/** Some MCP clients look here first; it carries the same OAuth metadata. */
export function GET(): Response {
  return json(authorizationServerMetadata());
}

export function OPTIONS(): Response {
  return preflight();
}
