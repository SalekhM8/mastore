import { createHash, createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "@/lib/crypto";

/**
 * Signed, self-contained tokens for the Claude and ChatGPT connector (OAuth 2.1 with PKCE).
 *
 * Nothing is stored per token: each one is `prefix + payload.signature`, the payload a small JSON
 * object, the signature HMAC-SHA256 under a key derived from OAUTH_STATE_SECRET for this purpose
 * alone. Revocation is per workspace: every token carries the workspace's token generation
 * (`settings.mcp_token_gen`), and "Disconnect AI assistants" bumps it, which voids every token at once.
 *
 * Kinds: a registered client (its name and redirect URIs, so registration needs no table), a
 * 2-minute authorization code bound to a PKCE challenge, a 1-hour access token, a 30-day refresh token,
 * and a 30-minute photo upload token for one product (src/lib/mcp/photos.ts).
 * A code is not single-use; PKCE means a stolen code is useless without the client's verifier.
 * See docs/security-and-compliance.md, "AI assistants".
 */

export const ACCESS_TTL_S = 60 * 60;
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;
export const CODE_TTL_S = 2 * 60;
export const SCOPE = "mastore";

const PREFIX = { client: "mcl_", code: "mac_", access: "mat_", refresh: "mrt_", upload: "mup_" } as const;
type Kind = keyof typeof PREFIX;

export interface ClientClaims {
  readonly k: "client";
  readonly n: string;
  readonly r: readonly string[];
  /** Token endpoint auth: "none" (public client with PKCE) or a client secret. */
  readonly a: "none" | "client_secret_post" | "client_secret_basic";
  readonly iat: number;
}
export interface CodeClaims {
  readonly k: "code";
  readonly cid: string;
  readonly ru: string;
  readonly cc: string;
  readonly u: string;
  readonly w: string;
  readonly g: number;
  readonly exp: number;
  readonly j: string;
}
export interface AccessClaims {
  readonly k: "access" | "refresh";
  readonly cid: string;
  readonly u: string;
  readonly w: string;
  readonly g: number;
  readonly exp: number;
  readonly j: string;
}
export interface UploadClaims {
  readonly k: "upload";
  readonly cid: string;
  readonly u: string;
  readonly w: string;
  readonly g: number;
  /** The one product photos may be added to. */
  readonly p: string;
  readonly exp: number;
  readonly j: string;
}
type Claims = ClientClaims | CodeClaims | AccessClaims | UploadClaims;

function key(secret: string): Buffer {
  return createHmac("sha256", secret).update("mastore-mcp-tokens-v1").digest();
}

export function nowS(): number {
  return Math.floor(Date.now() / 1000);
}

export function jti(): string {
  return randomBytes(9).toString("base64url");
}

export function signClaims(secret: string, claims: Claims): string {
  const payload = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sig = createHmac("sha256", key(secret)).update(payload).digest("base64url");
  return `${PREFIX[claims.k]}${payload}.${sig}`;
}

/** Verifies the signature, the kind and (for anything but a client) the expiry. Null when any fails. */
export function readClaims<K extends Kind>(
  secret: string,
  token: string | undefined | null,
  kind: K,
  now = nowS(),
):
  | (K extends "client"
      ? ClientClaims
      : K extends "code"
        ? CodeClaims
        : K extends "upload"
          ? UploadClaims
          : AccessClaims)
  | null {
  if (!token?.startsWith(PREFIX[kind])) return null;
  const body = token.slice(PREFIX[kind].length);
  const dot = body.indexOf(".");
  if (dot <= 0) return null;
  const payload = body.slice(0, dot);
  const sig = body.slice(dot + 1);
  const expected = createHmac("sha256", key(secret)).update(payload).digest("base64url");
  if (!safeEqual(sig, expected)) return null;
  let claims: Claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Claims;
  } catch {
    return null;
  }
  if (claims.k !== kind) return null;
  if (claims.k !== "client" && !(typeof claims.exp === "number" && claims.exp > now)) return null;
  return claims as never;
}

/** The secret a confidential client registered with: derived from its id, so nothing is stored. */
export function clientSecretFor(secret: string, clientId: string): string {
  return createHmac("sha256", key(secret)).update(`client-secret:${clientId}`).digest("base64url");
}

/** PKCE S256: base64url(sha256(verifier)) must equal the challenge. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(createHash("sha256").update(verifier).digest("base64url"), challenge);
}
