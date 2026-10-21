import type { SessionResponse } from "@contract/app-v1";
import type { Session } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";
import { ApiError, api, chooseWorkspace } from "./api";
import { supabase } from "./supabase";

const WORKSPACE_KEY = "mastore.workspace";

type State =
  | { status: "starting" }
  | { status: "signedOut" }
  /** Signed in, waiting for the server to say who and where. */
  | { status: "loading" }
  | { status: "ready"; me: SessionResponse }
  /** Signed in but the server refused the workspace (no workspace, or a problem reaching it). */
  | { status: "problem"; code: ApiError["code"]; message: string };

interface SessionApi {
  state: State;
  signInWithPassword(email: string, password: string): Promise<string | null>;
  signOut(): Promise<void>;
  switchWorkspace(id: string): Promise<void>;
  reload(): Promise<void>;
}

const Ctx = createContext<SessionApi | null>(null);

async function readChosen(): Promise<string | null> {
  if (Platform.OS === "web") return null;
  return SecureStore.getItemAsync(WORKSPACE_KEY);
}

async function writeChosen(id: string): Promise<void> {
  if (Platform.OS !== "web") await SecureStore.setItemAsync(WORKSPACE_KEY, id);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [state, setState] = useState<State>({ status: "starting" });

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id ?? null;

  const load = useCallback(async () => {
    setState((s) => (s.status === "ready" ? s : { status: "loading" }));
    try {
      chooseWorkspace(await readChosen());
      const me = await api<SessionResponse>("session");
      chooseWorkspace(me.workspace.id);
      setState({ status: "ready", me });
    } catch (e) {
      if (e instanceof ApiError && e.code === "unauthenticated") return; // signed out by api()
      const err = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load just now.");
      setState({ status: "problem", code: err.code, message: err.message });
    }
  }, []);

  useEffect(() => {
    if (session === undefined) return;
    if (!userId) {
      chooseWorkspace(null);
      setState({ status: "signedOut" });
      return;
    }
    load();
  }, [session, userId, load]);

  const value = useMemo<SessionApi>(
    () => ({
      state,
      async signInWithPassword(email, password) {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
        if (!error) return null;
        if (error.message.toLowerCase().includes("invalid login")) return "That email and password don't match.";
        if (error.status === 429) return "Too many tries. Wait a minute, then try again.";
        return "Couldn't sign in just now. Check your connection and try again.";
      },
      async signOut() {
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

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** The signed-in context. Only for screens behind the signed-in guard. */
export function useMe(): SessionResponse {
  const { state } = useSession();
  if (state.status !== "ready") throw new Error("useMe before the session is ready");
  return state.me;
}
