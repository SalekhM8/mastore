import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { supabase } from "./supabase";

/**
 * Google and Apple sign-in. Both end in a Supabase session; the session provider's auth listener
 * opens the app from there, exactly as after a password or code. A login with no workspace lands on
 * the "No workspace" screen like any other. Each returns a message for the seller, or null when it
 * worked or the seller backed out.
 */

/** Where Supabase sends the browser back to after Google: this app, by its scheme. */
const RETURN_URL = Linking.createURL("auth");

/** Reads the session out of the return address: tokens in the fragment, or a code to exchange. */
async function sessionFromReturn(url: string): Promise<string | null> {
  const [beforeHash, hash = ""] = url.split("#");
  const query = new URLSearchParams((beforeHash ?? "").split("?")[1] ?? "");
  const fragment = new URLSearchParams(hash);
  const failed = fragment.get("error_description") ?? query.get("error_description");
  if (failed) return "Google didn't sign you in. Please try again.";
  const access = fragment.get("access_token");
  const refresh = fragment.get("refresh_token");
  if (access && refresh) {
    const { error } = await supabase.auth.setSession({ access_token: access, refresh_token: refresh });
    return error ? "Couldn't finish signing in. Please try again." : null;
  }
  const code = query.get("code");
  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    return error ? "Couldn't finish signing in. Please try again." : null;
  }
  return "Couldn't finish signing in. Please try again.";
}

export async function signInWithGoogle(): Promise<string | null> {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: RETURN_URL, skipBrowserRedirect: true },
  });
  if (error || !data.url) return "Couldn't reach Mastore. Check your connection and try again.";
  const result = await WebBrowser.openAuthSessionAsync(data.url, RETURN_URL);
  if (result.type !== "success") return null; // closed or cancelled: nothing to say
  return sessionFromReturn(result.url);
}

/** Sign in with Apple is offered on iPhones that support it. */
export async function appleSignInAvailable(): Promise<boolean> {
  if (Platform.OS !== "ios") return false;
  return AppleAuthentication.isAvailableAsync().catch(() => false);
}

export async function signInWithApple(): Promise<string | null> {
  // Apple signs a hash of a one-time value; Supabase checks it against the value itself.
  const nonce = Crypto.randomUUID();
  const hashed = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce);
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL],
      nonce: hashed,
    });
    if (!credential.identityToken) return "Apple didn't sign you in. Please try again.";
    const { error } = await supabase.auth.signInWithIdToken({
      provider: "apple",
      token: credential.identityToken,
      nonce,
    });
    return error ? "Couldn't finish signing in with Apple. Please try again." : null;
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_REQUEST_CANCELED") return null;
    return "Apple didn't sign you in. Please try again.";
  }
}
