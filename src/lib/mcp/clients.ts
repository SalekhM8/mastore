import { readClaims } from "./tokens";

/**
 * Who is asking to connect. Two ways a client identifies itself:
 *
 * - Dynamic Client Registration (RFC 7591, the 2025 MCP spec): the client POSTs its name and redirect
 *   URIs to /oauth/register and gets back a client_id that is those details, signed. Nothing stored.
 * - Client ID Metadata Documents (the 2026-07-28 MCP spec): the client_id is an https URL serving
 *   the client's metadata as JSON, fetched here at authorization time.
 */

export interface ResolvedClient {
  readonly clientId: string;
  readonly name: string;
  readonly redirectUris: readonly string[];
  readonly auth: "none" | "client_secret_post" | "client_secret_basic";
}

/** https anywhere; plain http only back to this machine, for desktop apps. */
export function acceptableRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]");
}

/** A client's name, as shown on the Allow page: plain text, short. */
export function cleanName(raw: unknown, fallback: string): string {
  const s =
    typeof raw === "string"
      ? [...raw]
          .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127 && ch !== "<" && ch !== ">")
          .join("")
          .trim()
      : "";
  return (s || fallback).slice(0, 60);
}

/** A metadata URL is fetched only if it is https on a public-looking host name, never an IP literal. */
function fetchableMetadataUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local"))
    return null;
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return null;
  if (!host.includes(".")) return null;
  return u;
}

async function fetchMetadata(url: URL): Promise<ResolvedClient | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, { redirect: "error", signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 64 * 1024) return null;
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.client_id !== url.toString()) return null;
    const uris = Array.isArray(doc.redirect_uris)
      ? doc.redirect_uris.filter((x): x is string => typeof x === "string")
      : [];
    if (uris.length === 0 || !uris.every(acceptableRedirect)) return null;
    return {
      clientId: url.toString(),
      name: cleanName(doc.client_name, url.hostname),
      redirectUris: uris,
      auth: "none",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveClient(
  secret: string,
  clientId: string | null | undefined,
): Promise<ResolvedClient | null> {
  if (!clientId) return null;
  const registered = readClaims(secret, clientId, "client");
  if (registered) {
    return { clientId, name: registered.n, redirectUris: registered.r, auth: registered.a };
  }
  const url = fetchableMetadataUrl(clientId);
  return url ? fetchMetadata(url) : null;
}
