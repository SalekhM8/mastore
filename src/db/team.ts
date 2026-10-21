import { createHash, randomBytes } from "node:crypto";
import { db } from "./client";

/**
 * Team members and invites. Service connection only: reads member email addresses for the Team page
 * and the invite email, and never logs them.
 */

export interface MemberRow {
  user_id: string;
  email: string | null;
  role: "owner" | "member";
  created_at: Date;
}

export interface InviteRow {
  id: string;
  email: string;
  created_at: Date;
  expires_at: Date;
}

export const INVITE_DAYS = 7;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function listMembers(workspaceId: string): Promise<MemberRow[]> {
  return db()<MemberRow[]>`
    select m.user_id, u.email, m.role, m.created_at
    from public.workspace_members m join auth.users u on u.id = m.user_id
    where m.workspace_id = ${workspaceId}
    order by m.role = 'owner' desc, m.created_at`;
}

/**
 * The owner's email, so a member can be told who to ask. Only ever called for the caller's own
 * workspace (the workspace id comes from requireWorkspace), where members already see each other.
 */
export async function ownerEmail(workspaceId: string): Promise<string | null> {
  const rows = await db()<{ email: string | null }[]>`
    select u.email from public.workspace_members m join auth.users u on u.id = m.user_id
    where m.workspace_id = ${workspaceId} and m.role = 'owner' order by m.created_at limit 1`;
  return rows[0]?.email ?? null;
}

export async function listOpenInvites(workspaceId: string, now = new Date()): Promise<InviteRow[]> {
  return db()<InviteRow[]>`
    select id, email, created_at, expires_at from public.workspace_invites
    where workspace_id = ${workspaceId} and accepted_at is null and revoked_at is null and expires_at > ${now}
    order by created_at`;
}

/** Members plus open invites: what counts against the plan's seats. */
export async function seatsTaken(workspaceId: string, now = new Date()): Promise<number> {
  const rows = await db()<{ n: number }[]>`
    select (select count(*) from public.workspace_members where workspace_id = ${workspaceId})
         + (select count(*) from public.workspace_invites
             where workspace_id = ${workspaceId} and accepted_at is null and revoked_at is null and expires_at > ${now}) as n`;
  return Number(rows[0]?.n ?? 0);
}

export async function isMemberEmail(workspaceId: string, email: string): Promise<boolean> {
  const rows = await db()<{ ok: number }[]>`
    select 1 as ok from public.workspace_members m join auth.users u on u.id = m.user_id
    where m.workspace_id = ${workspaceId} and lower(u.email) = ${email.toLowerCase()}`;
  return rows.length > 0;
}

/**
 * Creates an invite, or refreshes the open one for that address with a new token and expiry.
 * Returns the raw token for the link; only its hash is stored.
 */
export async function upsertInvite(input: {
  workspaceId: string;
  email: string;
  invitedBy: string;
  now?: Date;
}): Promise<{ id: string; token: string }> {
  const token = randomBytes(32).toString("base64url");
  const now = input.now ?? new Date();
  const expires = new Date(now.getTime() + INVITE_DAYS * 86_400_000);
  const email = input.email.toLowerCase();
  const sql = db();
  const updated = await sql<{ id: string }[]>`
    update public.workspace_invites
    set token_hash = ${hashToken(token)}, expires_at = ${expires}, invited_by = ${input.invitedBy}, created_at = ${now}
    where workspace_id = ${input.workspaceId} and email = ${email} and accepted_at is null and revoked_at is null
    returning id`;
  if (updated[0]) return { id: updated[0].id, token };
  const rows = await sql<{ id: string }[]>`
    insert into public.workspace_invites (workspace_id, email, token_hash, invited_by, created_at, expires_at)
    values (${input.workspaceId}, ${email}, ${hashToken(token)}, ${input.invitedBy}, ${now}, ${expires})
    returning id`;
  return { id: (rows[0] as { id: string }).id, token };
}

export async function revokeInvite(workspaceId: string, inviteId: string): Promise<boolean> {
  const rows = await db()<{ id: string }[]>`
    update public.workspace_invites set revoked_at = now()
    where id = ${inviteId} and workspace_id = ${workspaceId} and accepted_at is null and revoked_at is null
    returning id`;
  return rows.length > 0;
}

export interface InviteLookup {
  id: string;
  workspace_id: string;
  workspace_name: string;
  email: string;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
  invited_by_email: string | null;
}

export async function findInvite(token: string): Promise<InviteLookup | null> {
  const rows = await db()<InviteLookup[]>`
    select i.id, i.workspace_id, w.name as workspace_name, i.email, i.expires_at, i.accepted_at, i.revoked_at,
           (select email from auth.users where id = i.invited_by) as invited_by_email
    from public.workspace_invites i join public.workspaces w on w.id = i.workspace_id and w.deleted_at is null
    where i.token_hash = ${hashToken(token)}`;
  return rows[0] ?? null;
}

export type AcceptResult = "joined" | "already_member" | "invalid" | "full";

/**
 * Adds the user as a member if the invite is open, unexpired and the plan has a free seat. One
 * transaction with the invite row locked, so the same link cannot be used twice at once.
 */
export async function acceptInvite(input: {
  token: string;
  userId: string;
  seats: number;
  now?: Date;
}): Promise<{ result: AcceptResult; workspaceId?: string }> {
  const now = input.now ?? new Date();
  return db().begin(async (tx) => {
    const [inv] = await tx<{ id: string; workspace_id: string }[]>`
      select id, workspace_id from public.workspace_invites
      where token_hash = ${hashToken(input.token)} and accepted_at is null and revoked_at is null and expires_at > ${now}
      for update`;
    if (!inv) return { result: "invalid" as const };
    const [existing] = await tx`
      select 1 from public.workspace_members where workspace_id = ${inv.workspace_id} and user_id = ${input.userId}`;
    if (existing) {
      await tx`update public.workspace_invites set accepted_at = ${now}, accepted_by = ${input.userId} where id = ${inv.id}`;
      return { result: "already_member" as const, workspaceId: inv.workspace_id };
    }
    const counted = await tx<{ n: number }[]>`
      select count(*)::int as n from public.workspace_members where workspace_id = ${inv.workspace_id}`;
    if ((counted[0]?.n ?? 0) >= input.seats) return { result: "full" as const, workspaceId: inv.workspace_id };
    await tx`insert into public.workspace_members (workspace_id, user_id, role) values (${inv.workspace_id}, ${input.userId}, 'member')`;
    await tx`update public.workspace_invites set accepted_at = ${now}, accepted_by = ${input.userId} where id = ${inv.id}`;
    return { result: "joined" as const, workspaceId: inv.workspace_id };
  });
}

/** Removes a member. The owner can never be removed this way. */
export async function removeMember(workspaceId: string, userId: string): Promise<boolean> {
  const rows = await db()<{ user_id: string }[]>`
    delete from public.workspace_members
    where workspace_id = ${workspaceId} and user_id = ${userId} and role <> 'owner'
    returning user_id`;
  return rows.length > 0;
}
