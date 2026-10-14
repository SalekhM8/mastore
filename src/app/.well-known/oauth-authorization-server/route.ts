import { authorizationServerMetadata, json, preflight } from "@/lib/mcp/metadata";

export function GET(): Response {
  return json(authorizationServerMetadata());
}

export function OPTIONS(): Response {
  return preflight();
}
