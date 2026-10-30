import type { SessionResponse } from "@contract/app-v1";
import { forgetCache, readCache, saveCache } from "./cache";

/** The cache key for who is signed in (not a workspace: it says which workspace). */
const ME = "me";

import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { isAuthApiError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { ApiError, api, chooseWorkspace } from "./api";
import { forgetUnlock } from "./biometric";
import { forgetThisPhone, registerThisPhone } from "./notifications";
import { AUTH_KEY, forgetPreviousInstall, secureStorage, supabase } from "./supabase";

const WORKSPACE_KEY = "mastore.workspace";

/** The splash never stays longer than this; after it the seller sees the offline screen with Try again. */
const LAUNCH_LIMIT_MS = 20_000;

export type ProblemCode = ApiError["code"];

/**
 * Every state has a screen and a way forward:
 * - starting: the splash, at most LAUNCH_LIMIT_MS;
 * - signedOut: Sign in;
 * - ready: the app (or the locked screen);
 * - problem: offline, Mastore unavailable, or no workspace, each with Try again and Sign out.
 * Reloads never pass back through a blank state: the current screen stays until the answer arrives.
 */
type State =
  | { status: "starting" }
  | { status: "signedOut" }
  | { status: "ready"; me: SessionResponse }
  | { status: "problem"; code: ProblemCode; message: string };

interface SessionApi {
  state: State;
  signInWithPassword(email: string, password: string): Promise<string | null>;
  /** Emails a sign-in code (and link). Never creates an account: the app is sign-in only. */
  sendSignInCode(email: string): Promise<string | null>;
  verifySignInCode(email: string, code: string): Promise<string | null>;
  sendPasswordReset(email: string): Promise<string | null>;
  signOut(): Promise<void>;
  switchWorkspace(id: string): Promise<void>;
  reload(): Promise<void>;
}

const Ctx = createContext<SessionApi | null>(null);

async function readChosen(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  return SecureStore.getItemAsync(WORKSPACE_KEY).catch(() => null);
}

async function writeChosen(id: string | null): Promise<void> {
  if (Platform.OS === "web") return;
  if (id) await SecureStore.setItemAsync(WORKSPACE_KEY, id).catch(() => {});
  else await SecureStore.deleteItemAsync(WORKSPACE_KEY).catch(() => {});
}

/** A session is stored even when it can't be used right now (offline with an expired access token). */
async function hasStoredSession(): Promise<boolean> {
  if (Platform.OS === "web") return Boolean(globalThis.localStorage?.getItem(AUTH_KEY));
  return (await secureStorage.getItem(AUTH_KEY)) !== null;
}

/** Supabase's answers for "no login with that email" when the app may not create one. */
const NO_LOGIN = new Set(["otp_disabled", "signup_disabled", "user_not_found"]);

const OFFLINE: State = {
  status: "problem",
  code: "offline",
  message: "You're offline, or the connection is too slow. Mastore will open once you're connected.",
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [auth, setAuth] = useState<{ event: AuthChangeEvent; session: Session | null } | null>(null);
  const [state, setState] = useState<State>({ status: "starting" });
  const generation = useRef(0);
  const current = useRef<State>(state);
  current.current = state;

  useEffect(() => {
    let sub: { unsubscribe(): void } | null = null;
    forgetPreviousInstall([AUTH_KEY])
      .then(() => (Platform.OS === "web" ? undefined : forgetWorkspaceWhenSignedOut()))
      .finally(() => {
        // Supabase's advice: never await its calls inside this callback, only record what happened.
        sub = supabase.auth.onAuthStateChange((event, session) => setAuth({ event, session })).data.subscription;
      });
    const watchdog = setTimeout(() => setState((s) => (s.status === "starting" ? OFFLINE : s)), LAUNCH_LIMIT_MS);
    return () => {
      sub?.unsubscribe();
      clearTimeout(watchdog);
    };
  }, []);

  const load = useCallback(async () => {
    const gen = ++generation.current;
    const apply = (next: State) => {
      if (gen === generation.current) setState(next);
    };
    try {
      chooseWorkspace(await readChosen());
      const me = await api<SessionResponse>("session");
      chooseWorkspace(me.workspace.id);
      apply({ status: "ready", me });
      saveCache(ME, "session", me);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load just now.");
      if (err.code === "unauthenticated") return; // api() signed out; the auth event moves us on
      const stored = err.code === "no_session" ? await hasStoredSession() : true;
      if (err.code === "no_session" && !stored) {
        apply({ status: "signedOut" });
        return;
      }
      // Offline (or a token that can't be refreshed offline): open on what the phone last saw,
      // read-only; each screen says it is offline and from when. Nothing saved: the offline screen.
      if (err.code === "offline" || err.code === "no_session") {
        const cached = readCache<SessionResponse>(ME, "session");
        if (cached) {
          chooseWorkspace(cached.data.workspace.id);
          apply({ status: "ready", me: cached.data });
        } else apply(OFFLINE);
        return;
      }
      apply({ status: "problem", code: err.code, message: err.message });
    }
  }, []);

  useEffect(() => {
    if (!auth) return;
    if (auth.session) {
      // Token refreshes keep the same user: nothing to reload once the app is showing.
      if (auth.event === "TOKEN_REFRESHED" && current.current.status === "ready") return;
      load();
      return;
    }
    generation.current++;
    if (auth.event === "SIGNED_OUT") {
      chooseWorkspace(null);
      // However it ended (signed out here, elsewhere, or the session was revoked): nothing stays.
      void forgetCache();
      setState({ status: "signedOut" });
      return;
    }
    // No usable session at launch: signed out, or signed in but offline with an expired token. Then
    // open on what the phone last saw, read-only, if anything.
    const gen = generation.current;
    hasStoredSession().then((stored) => {
      if (gen !== generation.current) return;
      if (!stored) {
        setState({ status: "signedOut" });
        return;
      }
      const cached = readCache<SessionResponse>(ME, "session");
      if (cached) {
        chooseWorkspace(cached.data.workspace.id);
        setState({ status: "ready", me: cached.data });
      } else setState(OFFLINE);
    });
  }, [auth, load]);

  // Back in front: pick up what changed elsewhere (paid on the web, invitation accepted, role changed).
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      const s = current.current.status;
      if (next === "active" && (s === "ready" || s === "problem")) load();
    });
    return () => sub.remove();
  }, [load]);

  const value = useMemo<SessionApi>(
    () => ({
      state,
      async signInWithPassword(email, password) {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
        if (!error) return null;
        if (isAuthRetryableFetchError(error)) return "Couldn't reach Mastore. Check your connection and try again.";
        if (error.code === "invalid_credentials") return "That email and password don't match.";
        if (error.code === "email_not_confirmed") return "Confirm your email first, using the link Mastore sent you.";
        if (error.code === "user_banned") return "This login has been turned off. Ask the workspace owner.";
        if (error.status === 429) return "Too many tries. Wait a minute, then try again.";
        if (isAuthApiError(error)) return "That email and password don't match.";
        return "Couldn't sign in just now. Please try again.";
      },
      async sendSignInCode(email) {
        const clean = email.trim().toLowerCase();
        if (!clean.includes("@")) return "Enter your email first.";
        const { error } = await supabase.auth.signInWithOtp({
          email: clean,
          options: {
            shouldCreateUser: false,
            // The email's link (sign-in on whatever device opens it) goes here, as the web's does.
            emailRedirectTo: "https://mastorehq.com/auth/confirm?next=%2Fapp",
          },
        });
        if (!error) return null;
        if (isAuthRetryableFetchError(error)) return "Couldn't reach Mastore. Check your connection and try again.";
        // The same answer whether or not the address has a login, so the screen never tells anyone
        // which emails have accounts: "no such login" (otp_disabled and friends), and Supabase's
        // one-email-a-minute throttle, which only ever applies to real logins. The code screen says
        // to use the newest email, which covers the throttled case.
        if (NO_LOGIN.has(error.code ?? "") || error.status === 429) return null;
        return "Couldn't send the email just now. Please try again, or use your password.";
      },
      async verifySignInCode(email, code) {
        const token = code.replace(/\D/g, "");
        if (token.length < 6) return "Enter the code from the email.";
        const { error } = await supabase.auth.verifyOtp({ email: email.trim().toLowerCase(), token, type: "email" });
        if (!error) return null;
        if (isAuthRetryableFetchError(error)) return "Couldn't reach Mastore. Check your connection and try again.";
        if (error.status === 429) return "Too many tries. Wait a minute, then try again.";
        // Supabase answers a mistyped code and an expired one the same way, so the message covers both.
        return "That code didn't work. Check it against the latest email, or send a new one.";
      },
      async sendPasswordReset(email) {
        const clean = email.trim().toLowerCase();
        if (!clean.includes("@")) return "Enter your email first.";
        const { error } = await supabase.auth.resetPasswordForEmail(clean, {
          redirectTo: "https://mastorehq.com/auth/confirm?next=%2Faccount%2Fpassword",
        });
        if (!error) return null;
        if (isAuthRetryableFetchError(error)) return "Couldn't reach Mastore. Check your connection and try again.";
        // Unknown addresses already get success from Supabase; the throttle only hits real logins.
        if (error.status === 429) return null;
        return "Couldn't send the email just now. Please try again.";
      },
      async signOut() {
        // While the session still works: this phone stops getting notifications (never waits long).
        await Promise.race([forgetThisPhone(), new Promise((r) => setTimeout(r, 4000))]);
        generation.current++;
        await writeChosen(null);
        await forgetUnlock();
        await forgetCache();
        await supabase.auth.signOut({ scope: "local" });
      },
      async switchWorkspace(id) {
        await writeChosen(id);
        chooseWorkspace(id);
        await load();
        // Notifications follow the workspace shown.
        void registerThisPhone();
      },
      reload: load,
    }),
    [state, load],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The chosen workspace belongs to a signed-in person; with nobody signed in (a fresh install too) it goes. */
async function forgetWorkspaceWhenSignedOut(): Promise<void> {
  if ((await secureStorage.getItem(AUTH_KEY)) === null) await writeChosen(null);
}

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/**
 * The signed-in context, for screens behind the signed-in guard. While such a screen is being
 * removed (after sign-out) it gets the last context rather than crashing.
 */
export function useMe(): SessionResponse {
  const { state } = useSession();
  const last = useRef<SessionResponse | null>(null);
  if (state.status === "ready") last.current = state.me;
  if (!last.current) throw new Error("useMe before the session is ready");
  return last.current;
}
