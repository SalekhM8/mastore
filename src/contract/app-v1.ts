/**
 * The phone app's API (/api/app/v1), as types the server and the app both import, so they cannot
 * disagree. Types only: no imports from app, db, jobs or connectors (the app bundles this file).
 * A change that breaks an older app build needs a new version path, not an edit here.
 */
import type { Feature } from "../domain/plans";

export type AppErrorCode =
  | "unauthenticated"
  | "no_workspace"
  | "locked"
  | "owner_only"
  | "not_found"
  | "invalid"
  /** Mastore couldn't check the sign-in just now. Not a sign-out: the app keeps the session and retries. */
  | "unavailable"
  | "server";

export interface AppErrorBody {
  error: { code: AppErrorCode; message: string };
}

export interface SessionResponse {
  user: { id: string; email: string | null };
  workspace: { id: string; name: string };
  role: "owner" | "member";
  /** The workspace can't be used in the app right now. The app shows a neutral screen and nothing else. */
  locked: boolean;
  /** What to show. Never a plan name or price (store rules). */
  features: readonly Feature[];
  workspaces: readonly { id: string; name: string }[];
}

/** The app sends the workspace it last chose here. It only picks among the user's own. */
export const WORKSPACE_HEADER = "x-mastore-workspace";
