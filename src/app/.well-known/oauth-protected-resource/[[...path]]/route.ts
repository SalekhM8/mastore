import { json, preflight, protectedResourceMetadata } from "@/lib/mcp/metadata";

/** Served at the root and at /api/mcp under it (RFC 9728 path insertion), for clients that use either. */
export function GET(): Response {
  return json(protectedResourceMetadata());
}

export function OPTIONS(): Response {
  return preflight();
}
