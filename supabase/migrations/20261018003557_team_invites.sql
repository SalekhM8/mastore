-------------------------------------------------------------------------------
-- Team logins (Pro): an owner invites someone by email; the invite link carries a random token, of
-- which only the SHA-256 hash is stored. Accepting adds a workspace_members row (server only).
-- See docs/architecture-and-data-model.md section 1 and docs/security-and-compliance.md.
-------------------------------------------------------------------------------

create table public.workspace_invites (
  id           uuid primary key default private.uuid_v7(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email        text not null check (email = lower(email) and char_length(email) between 3 and 320),
  token_hash   text not null unique check (char_length(token_hash) = 64),
  invited_by   uuid references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  accepted_by  uuid references auth.users(id) on delete set null,
  revoked_at   timestamptz
);
-- One open invite per address per workspace; resending replaces the token.
create unique index workspace_invites_open_idx on public.workspace_invites (workspace_id, email)
  where accepted_at is null and revoked_at is null;

alter table public.workspace_invites enable row level security;
create policy workspace_invites_select on public.workspace_invites for select to authenticated
  using ((select private.is_workspace_owner(workspace_id)));
revoke insert, update, delete on public.workspace_invites from authenticated;
grant select on public.workspace_invites to authenticated;
