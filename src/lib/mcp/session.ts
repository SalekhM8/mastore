import { db } from "@/db/client";
import { access, type BillingColumns, billingState, currentPlan } from "@/domain/billing";
import { hasFeature } from "@/domain/plans";
import { billingConfigured } from "@/lib/stripe";
import { ACCESS_TTL_S, type AccessClaims, jti, nowS, REFRESH_TTL_S, readClaims, SCOPE, signClaims } from "./tokens";

/** Who a connector token acts for. */
export interface McpPrincipal {
  readonly userId: string;
  readonly workspaceId: string;
  readonly clientId: string;
}

/** The workspace's current token generation. Bumping it voids every connector token at once. */
export async function tokenGeneration(workspaceId: string): Promise<number> {
  const rows = await db()<{ g: string | null }[]>`
    select settings->>'mcp_token_gen' as g from public.workspaces where id = ${workspaceId}`;
  const g = Number(rows[0]?.g ?? 0);
  return Number.isFinite(g) ? g : 0;
}

export async function isMember(workspaceId: string, userId: string): Promise<boolean> {
  const rows = await db()<{ ok: number }[]>`
    select 1 as ok from public.workspace_members where workspace_id = ${workspaceId} and user_id = ${userId}`;
  return rows.length > 0;
}

/**
 * Claude and ChatGPT are on Growth and Pro (and in every trial, which runs on Growth). A workspace
 * locked for billing (trial over, unpaid, cancelled) has none, as it has no app either.
 */
export async function assistantAccess(workspaceId: string): Promise<"ok" | "plan" | "locked"> {
  const rows = await db()<(BillingColumns & { settings: Record<string, unknown> | null })[]>`
    select billing_status, stripe_subscription_id, trial_ends_at, feature_flags, plan, billing_interval, settings
    from public.workspaces where id = ${workspaceId} and deleted_at is null`;
  const row = rows[0];
  if (!row) return "locked";
  const state = billingState(row);
  if (billingConfigured()) {
    const since = row.settings?.billing_past_due_since;
    if (access(state, new Date(), typeof since === "string" ? new Date(since) : null).kind === "locked")
      return "locked";
  }
  return hasFeature(currentPlan(state), "assistants") ? "ok" : "plan";
}

/** Connecting an assistant is the owner's call, like connecting a shop. */
export async function isOwner(workspaceId: string, userId: string): Promise<boolean> {
  const rows = await db()<{ ok: number }[]>`
    select 1 as ok from public.workspace_members
    where workspace_id = ${workspaceId} and user_id = ${userId} and role = 'owner'`;
  return rows.length > 0;
}

export async function assistantsAllowed(workspaceId: string): Promise<boolean> {
  return (await assistantAccess(workspaceId)) === "ok";
}

/** Disconnect every AI assistant from this workspace. Returns the new generation. */
export async function revokeAllConnectorTokens(workspaceId: string): Promise<number> {
  const next = (await tokenGeneration(workspaceId)) + 1;
  await db()`
    update public.workspaces
    set settings = settings || jsonb_build_object('mcp_token_gen', ${next}::int)
    where id = ${workspaceId}`;
  return next;
}

export function issueTokens(
  secret: string,
  p: McpPrincipal & { generation: number },
): { access_token: string; refresh_token: string; token_type: "Bearer"; expires_in: number; scope: string } {
  const now = nowS();
  const base = { cid: p.clientId, u: p.userId, w: p.workspaceId, g: p.generation };
  return {
    access_token: signClaims(secret, { k: "access", ...base, exp: now + ACCESS_TTL_S, j: jti() }),
    refresh_token: signClaims(secret, { k: "refresh", ...base, exp: now + REFRESH_TTL_S, j: jti() }),
    token_type: "Bearer",
    expires_in: ACCESS_TTL_S,
    scope: SCOPE,
  };
}

/**
 * A token is good when its signature and expiry check out, the workspace has not disconnected AI
 * assistants since it was issued, the user is still a member of the workspace, and the workspace's
 * plan includes assistants.
 */
export async function principalFrom(
  secret: string,
  token: string | undefined,
  kind: "access" | "refresh",
): Promise<(McpPrincipal & { claims: AccessClaims }) | null> {
  const claims = readClaims(secret, token, kind);
  if (!claims) return null;
  if ((await tokenGeneration(claims.w)) !== claims.g) return null;
  if (!(await isMember(claims.w, claims.u))) return null;
  if (!(await assistantsAllowed(claims.w))) return null;
  return { userId: claims.u, workspaceId: claims.w, clientId: claims.cid, claims };
}
