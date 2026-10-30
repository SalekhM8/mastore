import { type AppErrorBody, type AppErrorCode, WORKSPACE_HEADER } from "@contract/app-v1";
import NetInfo from "@react-native-community/netinfo";
import { config } from "./config";
import { supabase } from "./supabase";

/** A refusal or failure, with words fit to show the seller. */
export class ApiError extends Error {
  constructor(
    readonly code: AppErrorCode | "offline" | "no_session",
    message: string,
  ) {
    super(message);
  }
}

/** No screen waits longer than this; after it the seller is told and can try again. */
const TIMEOUT_MS = 15_000;

const OFFLINE = "You're offline, or the connection is too slow. Check it and try again.";
const NOT_SENT = "You're offline, so nothing was sent. Try again once you're connected.";
const MAYBE_DONE =
  "The connection dropped, so Mastore may or may not have made that change. Pull down to check before trying again.";

let workspaceId: string | null = null;

/** The workspace chosen in the switcher. The server only honours it if the user belongs to it. */
export function chooseWorkspace(id: string | null): void {
  workspaceId = id;
}

/**
 * One call to the app API, signed with the current session.
 * - No session in memory ("no_session"): the caller decides whether that is signed out or offline.
 * - The server refuses the token ("unauthenticated"): the session is over there (signed out
 *   elsewhere, user removed), so the app signs out here too.
 * - The server couldn't check the token ("unavailable"): kept signed in, shown as a retry.
 */
export async function api<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError("no_session", OFFLINE);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
  if (workspaceId) headers[WORKSPACE_HEADER] = workspaceId;
  if (init.body !== undefined) headers["content-type"] = "application/json";

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/api/app/v1/${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: abort.signal,
    });
  } catch {
    if (init.method !== "POST") throw new ApiError("offline", OFFLINE);
    // No connection at all: nothing went. A connection that dropped mid-way: it may have.
    const net = await NetInfo.fetch().catch(() => null);
    throw new ApiError("offline", net?.isConnected === false ? NOT_SENT : MAYBE_DONE);
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return (await res.json()) as T;

  const body = (await res.json().catch(() => null)) as AppErrorBody | null;
  if (body?.error) {
    if (body.error.code === "unauthenticated") await supabase.auth.signOut({ scope: "local" });
    throw new ApiError(body.error.code, body.error.message);
  }
  throw new ApiError("server", "Mastore couldn't do that just now. Please try again in a minute.");
}

/** A file from the app API (the data export), as text. Same signing, timeout and errors as api(). */
export async function apiText(path: string): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError("no_session", OFFLINE);
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (workspaceId) headers[WORKSPACE_HEADER] = workspaceId;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/api/app/v1/${path}`, { headers, signal: abort.signal });
  } catch {
    throw new ApiError("offline", OFFLINE);
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return res.text();
  const body = (await res.json().catch(() => null)) as AppErrorBody | null;
  if (body?.error?.code === "unauthenticated") await supabase.auth.signOut({ scope: "local" });
  throw new ApiError(body?.error?.code ?? "server", body?.error?.message ?? "Mastore couldn't do that just now.");
}
