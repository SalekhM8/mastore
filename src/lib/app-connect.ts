import { createHash, createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "./crypto";

/**
 * Connecting a marketplace from the phone app (docs/security-and-compliance.md section 7).
 *
 * 1. The app makes a secret (the verifier) and sends only its SHA-256 (the challenge) when it asks the
 *    app API, as the owner, for a ticket. The ticket is signed, names the user, workspace, marketplace
 *    and challenge, and lasts two minutes.
 * 2. The phone's sign-in browser opens the connect start URL with it. The start route re-checks the
 *    owner and starts the marketplace's sign-in; the OAuth state carries the challenge.
 * 3. The callback never connects anything in app mode. It parks the marketplace's answer as a pending
 *    connection and hands the app the pending token plus a signed binding (user, workspace,
 *    challenge, token), through the app's address.
 * 4. Only the app that holds the verifier, signed in as that user, can claim it, once.
 *
 * So a ticket or link that reaches anyone else (an attacker who sends a victim their own link, a
 * leaked URL, another app that registers the same address) cannot attach a shop to a workspace:
 * the browser that signs in never holds the verifier, and the app that holds it is the one that asked.
 * Signed with the OAuth state secret under labels of their own, so no token passes for another.
 */

export interface ConnectTicket {
  readonly workspaceId: string;
  readonly userId: string;
  readonly channel: string;
  /** SHA-256 of the app's verifier, base64url. */
  readonly challenge: string;
  /**
   * Shopify and WooCommerce: the store's address the owner typed in the app, already checked. Bound
   * into the ticket so the start uses this one, never an address added to the link.
   */
  readonly shop?: string;
  readonly exp: number;
  readonly jti: string;
}

/** The base64url SHA-256 of a verifier: what the app sends first, and the check when it finishes. */
export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A challenge or verifier as the app sends it: 43 to 128 base64url characters (RFC 7636's shape). */
export function wellFormed(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(v);
}

const TTL_S = 120;
const LABEL = "app-connect-ticket:";

/** Where the in-app browser hands back to the app (the app's own scheme, mobile/app.json). */
export const APP_RETURN = "mastore://connected";

function sign(secret: string, payload: string, label = LABEL): string {
  return createHmac("sha256", secret)
    .update(label + payload)
    .digest("base64url");
}

export function createConnectTicket(
  secret: string,
  input: { workspaceId: string; userId: string; channel: string; challenge: string; shop?: string },
  now: () => number = () => Math.floor(Date.now() / 1000),
): string {
  const body: ConnectTicket = { ...input, exp: now() + TTL_S, jti: randomBytes(12).toString("base64url") };
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

export function verifyConnectTicket(
  secret: string,
  ticket: string,
  now: () => number = () => Math.floor(Date.now() / 1000),
): ConnectTicket | null {
  const parts = ticket.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, sig] = parts;
  if (!safeEqual(sig, sign(secret, payload))) return null;
  try {
    const body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as ConnectTicket;
    if (typeof body.exp !== "number" || body.exp < now()) return null;
    if (
      typeof body.workspaceId !== "string" ||
      typeof body.userId !== "string" ||
      typeof body.channel !== "string" ||
      !wellFormed(body.challenge) ||
      (body.shop !== undefined && (typeof body.shop !== "string" || body.shop.length > 300))
    )
      return null;
    return body;
  } catch {
    return null;
  }
}

/** What a pending connection from the app is bound to. */
export interface ConnectBinding {
  readonly tokenHash: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly challenge: string;
  readonly exp: number;
}

const BIND_LABEL = "app-connect-binding:";
const BIND_TTL_S = 10 * 60;

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createBinding(
  secret: string,
  input: Omit<ConnectBinding, "exp" | "tokenHash"> & { token: string },
  now: () => number = () => Math.floor(Date.now() / 1000),
): string {
  const body: ConnectBinding = {
    tokenHash: tokenHash(input.token),
    workspaceId: input.workspaceId,
    userId: input.userId,
    challenge: input.challenge,
    exp: now() + BIND_TTL_S,
  };
  const payload = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  return `${payload}.${sign(secret, payload, BIND_LABEL)}`;
}

/**
 * The binding, if it verifies and belongs to this finish: the same user and workspace, the verifier
 * whose hash it names, and the pending token it was made for.
 */
export function verifyBinding(
  secret: string,
  binding: string,
  finish: { token: string; verifier: string; userId: string; workspaceId: string },
  now: () => number = () => Math.floor(Date.now() / 1000),
): ConnectBinding | null {
  const parts = binding.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [payload, sig] = parts;
  if (!safeEqual(sig, sign(secret, payload, BIND_LABEL))) return null;
  let body: ConnectBinding;
  try {
    body = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as ConnectBinding;
  } catch {
    return null;
  }
  if (typeof body.exp !== "number" || body.exp < now()) return null;
  if (body.userId !== finish.userId || body.workspaceId !== finish.workspaceId) return null;
  if (!safeEqual(body.challenge, challengeOf(finish.verifier))) return null;
  if (!safeEqual(body.tokenHash, tokenHash(finish.token))) return null;
  return body;
}

/** The app's return address: the pending connection to claim, or an error. Nothing secret enough to use alone. */
export function appReturn(outcome: { error: string } | { pending: string; binding: string }): string {
  const u = new URL(APP_RETURN);
  if ("error" in outcome) u.searchParams.set("error", outcome.error);
  else {
    u.searchParams.set("pending", outcome.pending);
    u.searchParams.set("binding", outcome.binding);
  }
  return u.toString();
}

/** The state carries the app's challenge; this reads the app flag without trusting it, only to route an error. */
export function claimsApp(state: string | null): boolean {
  try {
    const body = JSON.parse(Buffer.from((state ?? "").split(".")[0] ?? "", "base64url").toString("utf8")) as {
      app?: unknown;
    };
    return body.app === true;
  } catch {
    return false;
  }
}
