import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { ApiError, api } from "./api";

/** Where the marketplace's sign-in hands back to the app (src/lib/app-connect.ts on the server). */
const RETURN = "mastore://connected";

export type ConnectResult =
  | { kind: "connected"; notice: string; accountId: string; isNew: boolean }
  | { kind: "error"; message: string }
  | { kind: "cancelled" };

function base64url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Bytes as unpadded base64url, without relying on the JavaScript engine having btoa. */
function toBase64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    const chars = i + 2 < bytes.length ? 4 : i + 1 < bytes.length ? 3 : 2;
    for (let k = 0; k < chars; k++) out += ALPHABET[(n >> (18 - 6 * k)) & 63];
  }
  return out;
}

/**
 * Connect or reconnect a marketplace (docs/security-and-compliance.md section 7):
 * 1. A secret stays on this phone; the server gets only its SHA-256 with the request for a link.
 * 2. The link opens in the phone's sign-in browser, in a private session that shares no website
 *    cookies with anything else; the seller signs in to the marketplace there.
 * 3. Mastore parks the marketplace's answer and hands this app a pending token through its address.
 * 4. This app, signed in as the owner, finishes it with the secret. Nobody else can.
 *
 * Shopify and WooCommerce also take the store's address (`shop`). The server checks it and binds it
 * into the link; an address it refuses comes back as an error before any browser opens.
 */
export async function connectMarketplace(channel: string, shop?: string): Promise<ConnectResult> {
  // 32 random bytes from the phone's secure generator: 43 characters, as RFC 7636 asks.
  const verifier = toBase64url(Crypto.getRandomBytes(32));
  const challenge = base64url(
    await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
      encoding: Crypto.CryptoEncoding.BASE64,
    }),
  );
  let url: string;
  try {
    const body = { channel, challenge, ...(shop !== undefined ? { shop } : {}) };
    url = (await api<{ url: string }>("marketplaces/connect", { method: "POST", body })).url;
  } catch (e) {
    return { kind: "error", message: e instanceof ApiError ? e.message : "Mastore couldn't start that just now." };
  }
  const r = await WebBrowser.openAuthSessionAsync(url, RETURN, { preferEphemeralSession: true });
  if (r.type !== "success") return { kind: "cancelled" };
  const back = new URL(r.url);
  const error = back.searchParams.get("error");
  if (error) return { kind: "error", message: error };
  const pending = back.searchParams.get("pending");
  const binding = back.searchParams.get("binding");
  if (!pending || !binding)
    return { kind: "error", message: "The marketplace didn't finish connecting. Nothing was changed." };
  try {
    const done = await api<{ notice: string; accountId: string; isNew: boolean }>("marketplaces/connect/finish", {
      method: "POST",
      body: { pending, binding, verifier },
    });
    return { kind: "connected", ...done };
  } catch (e) {
    return {
      kind: "error",
      message: e instanceof ApiError ? e.message : "Mastore couldn't finish connecting just now.",
    };
  }
}
