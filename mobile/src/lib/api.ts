import { type AppErrorBody, type AppErrorCode, WORKSPACE_HEADER } from "@contract/app-v1";
import { config } from "./config";
import { supabase } from "./supabase";

/** A refusal or failure, with words fit to show the seller. */
export class ApiError extends Error {
  constructor(
    readonly code: AppErrorCode | "offline" | "server",
    message: string,
  ) {
    super(message);
  }
}

let workspaceId: string | null = null;

/** The workspace chosen in the switcher. The server only honours it if the user belongs to it. */
export function chooseWorkspace(id: string | null): void {
  workspaceId = id;
}

/**
 * One call to the app API, signed with the current session. A refused token means the session is
 * over on the server (signed out elsewhere, user removed), so the app signs out here too.
 */
export async function api<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ApiError("unauthenticated", "Please sign in again.");
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
  if (workspaceId) headers[WORKSPACE_HEADER] = workspaceId;
  if (init.body !== undefined) headers["content-type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}/api/app/v1/${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError("offline", "You're offline. Check your connection and try again.");
  }
  if (res.ok) return (await res.json()) as T;

  const body = (await res.json().catch(() => null)) as AppErrorBody | null;
  if (body?.error) {
    if (body.error.code === "unauthenticated") await supabase.auth.signOut({ scope: "local" });
    throw new ApiError(body.error.code, body.error.message);
  }
  throw new ApiError("server", "Mastore couldn't do that just now. Please try again in a minute.");
}
