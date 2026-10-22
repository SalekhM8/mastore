import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "./api";
import { readCache, saveCache } from "./cache";
import { useLiveVersion } from "./live";
import { useMe } from "./session";

/** The banner over a screen shown from the phone's copy: "You're offline. This is how things looked at 14:05." */
export function offlineAt(at: number): ApiError {
  const time = new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/London",
  });
  const today = new Date(at).toDateString() === new Date().toDateString();
  const when = today
    ? time
    : `${new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" })}, ${time}`;
  return new ApiError("offline", `You're offline. This is how things looked at ${when}.`);
}

export type ScreenState<T> =
  | { status: "loading" }
  | { status: "error"; error: ApiError }
  | { status: "ready"; data: T; refreshing: boolean; error: ApiError | null };

/**
 * A screen's one call (docs/mobile-app.md section 2). Loads on first show, reloads quietly when it
 * comes back into view, when something changes live, or on pull to refresh. Once loaded, a failed
 * reload keeps what is on screen and reports the error beside it, never a blank screen.
 */
export function useScreen<T>(path: string): ScreenState<T> & {
  /** Pull to refresh: shows the spinner. */
  refresh(): Promise<void>;
  /** After an action, or while waiting on a marketplace: reloads without the spinner. */
  reload(): Promise<void>;
} {
  const me = useMe();
  const workspaceId = useRef(me.workspace.id);
  workspaceId.current = me.workspace.id;
  const version = useLiveVersion();
  const [state, setState] = useState<ScreenState<T>>({ status: "loading" });
  const generation = useRef(0);
  const focused = useRef(false);
  const seenVersion = useRef(version);

  const load = useCallback(
    async (pull: boolean) => {
      const gen = ++generation.current;
      if (pull) setState((s) => (s.status === "ready" ? { ...s, refreshing: true } : s));
      try {
        const data = await api<T>(path);
        if (gen === generation.current) {
          setState({ status: "ready", data, refreshing: false, error: null });
          saveCache(workspaceId.current, path, data);
        }
      } catch (e) {
        if (gen !== generation.current) return;
        const error = e instanceof ApiError ? e : new ApiError("server", "Mastore couldn't load this just now.");
        setState((s) => {
          // Still offline: keep saying how old what's shown is.
          if (s.status === "ready" && s.error?.code === "offline" && error.code === "offline")
            return { ...s, refreshing: false };
          if (s.status === "ready") return { ...s, refreshing: false, error };
          // Offline with nothing on screen: what this screen showed last time, read-only, and from when.
          const cached =
            error.code === "offline" || error.code === "no_session" ? readCache<T>(workspaceId.current, path) : null;
          return cached
            ? { status: "ready", data: cached.data, refreshing: false, error: offlineAt(cached.at) }
            : { status: "error", error };
        });
      }
    },
    [path],
  );

  // A different workspace is different data: start again. The same screen asking for something else
  // (Orders' period) keeps what it shows while the new answer loads.
  const shownFor = useRef(me.workspace.id);
  useEffect(() => {
    const sameWorkspace = shownFor.current === me.workspace.id;
    shownFor.current = me.workspace.id;
    if (sameWorkspace) setState((s) => (s.status === "ready" ? { ...s, refreshing: false } : { status: "loading" }));
    else setState({ status: "loading" });
    load(false);
  }, [load, me.workspace.id]);

  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    // Out of view, nothing to do: coming back into view reloads anyway.
    if (focused.current) load(false);
  }, [version, load]);

  // The latest load, so a new path doesn't re-run the focus effect and load twice.
  const loadRef = useRef(load);
  loadRef.current = load;
  const first = useRef(true);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (first.current) first.current = false;
      else {
        // Coming back into view: reload, which also covers live changes missed while away.
        loadRef.current(false);
      }
      return () => {
        focused.current = false;
      };
    }, []),
  );

  return { ...state, refresh: () => load(true), reload: () => load(false) };
}
