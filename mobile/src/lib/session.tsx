import type { SessionResponse } from "@contract/app-v1";
import type { AuthChangeEvent, Session } from "@supabase/supabase-js";
import { isAuthApiError, isAuthRetryableFetchError } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { ApiError, api, chooseWorkspace } from "./api";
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
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load just now.");
      if (err.code === "unauthenticated") return; // api() signed out; the auth event moves us on
      if (err.code === "no_session") {
        apply((await hasStoredSession()) ? OFFLINE : { status: "signedOut" });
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
      setState({ status: "signedOut" });
      return;
    }
    // No usable session at launch: signed out, or signed in but offline with an expired token.
    const gen = generation.current;
    hasStoredSession().then((stored) => {
      if (gen === generation.current) setState(stored ? OFFLINE : { status: "signedOut" });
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
      async sendPasswordReset(email) {
        const clean = email.trim().toLowerCase();
        if (!clean.includes("@")) return "Enter your email first.";
        const { error } = await supabase.auth.resetPasswordForEmail(clean, {
          redirectTo: "https://mastorehq.com/auth/confirm?next=%2Faccount%2Fpassword",
        });
        if (!error) return null;
        if (error.code === "over_email_send_rate_limit") return "Too many emails in the last hour. Try again later.";
        return "Couldn't send the email just now. Please try again.";
      },
      async signOut() {
        generation.current++;
        await writeChosen(null);
        await supabase.auth.signOut({ scope: "local" });
      },
      async switchWorkspace(id) {
        await writeChosen(id);
        chooseWorkspace(id);
        await load();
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
