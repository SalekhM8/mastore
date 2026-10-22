import { createClient, isAuthRetryableFetchError, type SupabaseClient } from "@supabase/supabase-js";
import { type AppErrorCode, WORKSPACE_HEADER } from "@/contract/app-v1";
import { membershipsForUser } from "@/db/memberships";
import { accessFor, type BillingState, billingState, currentPlan } from "@/domain/billing";
import { type Feature, PLANS } from "@/domain/plans";
import { billingConfigured } from "@/lib/stripe";
import { SUPABASE_JWKS } from "@/lib/supabase/jwks";
import type { SessionUser } from "@/lib/supabase/server";

export { WORKSPACE_HEADER };

/**
 * Who a phone app request acts for. The same rules as requireWorkspace/requireOwner on the web: the
 * user must be a member, a chosen workspace counts only if they still belong to it, a missing role is
 * never owner, and the billing lock applies. Nothing here names a plan or a price (store rules,
 * docs/mobile-app.md section 1): the app learns which features to show, never why.
 */
export interface AppContext {
  userId: string;
  email: string | null;
  workspace: { id: string; name: string };
  role: "owner" | "member";
  /** The workspace can't be used in the app right now. The app shows a neutral screen. */
  locked: boolean;
  features: readonly Feature[];
  workspaces: readonly { id: string; name: string }[];
  /** Founder and test workspaces (billing exempt): they may connect marketplaces not yet open to all. Never sent to the app. */
  exempt: boolean;
  /** For the operations that need it (seats, closing the workspace). Never sent to the app. */
  billing: BillingState;
}

const STATUS: Record<AppErrorCode, number> = {
  unauthenticated: 401,
  no_workspace: 403,
  locked: 403,
  owner_only: 403,
  not_found: 404,
  invalid: 400,
  unavailable: 503,
  server: 500,
};

const MESSAGE: Record<AppErrorCode, string> = {
  unauthenticated: "Please sign in again.",
  no_workspace: "This login isn't part of a Mastore workspace.",
  locked: "This workspace can't be used in the app right now.",
  owner_only: "Only the workspace owner can do that.",
  not_found: "That isn't here any more.",
  invalid: "Something in that request wasn't right.",
  unavailable: "Mastore couldn't check your sign-in just now. Please try again in a minute.",
  server: "Mastore couldn't do that just now. Please try again in a minute.",
};

/** Every app response is private to one person and never cached on the way. */
const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * The app's development preview runs in a browser at this origin. The native app sends no Origin.
 * Safe to allow: the API takes only a bearer token, never cookies, so a page here can do nothing
 * without the seller's token.
 */
const PREVIEW_ORIGIN = "http://localhost:8081";

function withCors(req: Request, res: Response): Response {
  if (req.headers.get("origin") === PREVIEW_ORIGIN) {
    res.headers.set("Access-Control-Allow-Origin", PREVIEW_ORIGIN);
    res.headers.set("Vary", "Origin");
  }
  return res;
}

/** The browser preview's preflight. */
export function appPreflight(req: Request): Response {
  const res = new Response(null, { status: 204 });
  if (req.headers.get("origin") === PREVIEW_ORIGIN) {
    res.headers.set("Access-Control-Allow-Origin", PREVIEW_ORIGIN);
    res.headers.set("Access-Control-Allow-Methods", "GET, POST");
    res.headers.set("Access-Control-Allow-Headers", `authorization, content-type, ${WORKSPACE_HEADER}`);
    res.headers.set("Access-Control-Max-Age", "600");
    res.headers.set("Vary", "Origin");
  }
  return res;
}

export function appJson<T>(body: T, init: { status?: number } = {}): Response {
  return Response.json(body, { status: init.status ?? 200, headers: NO_STORE });
}

export function appError(code: AppErrorCode, message?: string): Response {
  return appJson({ error: { code, message: message ?? MESSAGE[code] } }, { status: STATUS[code] });
}

/** The access token from `Authorization: Bearer …`, or null. */
export function bearerToken(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return m ? m[1] : null;
}

/** One client for the process, so a key set downloaded after a key rotation is cached, not fetched per request. */
let verifier: SupabaseClient | undefined;

function tokenVerifier(): SupabaseClient {
  verifier ??= createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
  );
  return verifier;
}

/**
 * The verified user behind an access token, null when the token is bad (expired, forged, malformed),
 * or "unavailable" when it could not be checked (the Auth server or key download failed). Checked
 * locally against the bundled public key, as currentUser does for the web, so normally no round trip.
 * The difference matters: the app signs out on a bad token, but must not on a blip.
 */
export async function userFromToken(token: string): Promise<SessionUser | null | "unavailable"> {
  try {
    const { data, error } = await tokenVerifier().auth.getClaims(token, { jwks: SUPABASE_JWKS });
    if (error) return isAuthRetryableFetchError(error) ? "unavailable" : null;
    if (!data?.claims?.sub) return null;
    const email = data.claims.email;
    return { id: data.claims.sub, email: typeof email === "string" ? email : null };
  } catch (e) {
    // auth-js throws, rather than returning an error, for some malformed tokens (alg "none").
    return isAuthRetryableFetchError(e) ? "unavailable" : null;
  }
}

/**
 * The context for a verified user: their chosen workspace if they still belong to it, else their
 * first. Null when they belong to none. A failed lookup is retried once, then thrown, never read as
 * "no workspace" (see lib/workspace.ts).
 */
export async function appContextFor(
  user: SessionUser,
  chosenWorkspaceId: string | null,
  now: Date = new Date(),
): Promise<AppContext | null> {
  let rows: Awaited<ReturnType<typeof membershipsForUser>>;
  try {
    rows = await membershipsForUser(user.id);
  } catch {
    rows = await membershipsForUser(user.id);
  }
  const row = rows.find((r) => r.id === chosenWorkspaceId) ?? rows[0];
  if (!row) return null;
  const state = billingState({
    ...row,
    trial_ends_at: row.trial_ends_at instanceof Date ? row.trial_ends_at.toISOString() : row.trial_ends_at,
  });
  const locked = billingConfigured() && accessFor(state, now, row.settings).kind === "locked";
  return {
    userId: user.id,
    email: user.email,
    workspace: { id: row.id, name: row.name },
    role: row.role === "owner" ? "owner" : "member",
    locked,
    features: locked ? [] : PLANS[currentPlan(state, now)].features,
    workspaces: rows.map((r) => ({ id: r.id, name: r.name })),
    exempt: state.exempt,
    billing: state,
  };
}

type Handler<P> = (req: Request, ctx: AppContext, params: P) => Promise<Response>;

/**
 * Wraps an app route: verifies the bearer token, resolves the workspace and role, refuses a locked
 * workspace (unless the route serves the locked screen itself) and members on owner-only routes.
 * Every id a handler reads must be scoped to `ctx.workspace.id`.
 */
export function appRoute<P = Record<string, never>>(
  handler: Handler<P>,
  opts: { owner?: boolean; allowLocked?: boolean } = {},
): (req: Request, route: { params: Promise<P> }) => Promise<Response> {
  return async (req, route) => {
    try {
      return withCors(req, await handle(req, route));
    } catch {
      // Never Next's bare 500: the app needs its own shape, no-store and the preview's CORS header.
      return withCors(req, appError("server"));
    }
  };

  async function handle(req: Request, route: { params: Promise<P> }): Promise<Response> {
    const token = bearerToken(req);
    if (!token) return appError("unauthenticated");
    const user = await userFromToken(token);
    if (user === "unavailable") return appError("unavailable");
    if (!user) return appError("unauthenticated");
    const ctx = await appContextFor(user, req.headers.get(WORKSPACE_HEADER));
    if (!ctx) return appError("no_workspace");
    if (ctx.locked && !opts.allowLocked) return appError("locked");
    if (opts.owner && ctx.role !== "owner") return appError("owner_only");
    return handler(req, ctx, await route.params);
  }
}

/**
 * Whether a user owns a workspace right now, for a flow that carries its own proof of who started it
 * (the app's connect ticket, a connect started from the app): never trusts a role carried in it.
 */
export async function ownerOf(userId: string, workspaceId: string): Promise<{ exempt: boolean } | null> {
  const row = (await membershipsForUser(userId)).find((r) => r.id === workspaceId);
  if (row?.role !== "owner") return null;
  return {
    exempt: billingState({
      ...row,
      trial_ends_at: row.trial_ends_at instanceof Date ? row.trial_ends_at.toISOString() : row.trial_ends_at,
    }).exempt,
  };
}
