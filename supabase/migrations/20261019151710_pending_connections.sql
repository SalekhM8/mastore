-------------------------------------------------------------------------------
-- A marketplace connection that started on the marketplace's side (TikTok Shop's app store "Install")
-- before the seller is signed in to Mastore. The code is exchanged at once (codes expire in minutes);
-- the credentials wait here, encrypted like channel_accounts.credentials_ciphertext, for at most an
-- hour until the seller signs in and confirms which workspace gets the shop. Single use. The browser
-- holds only a random token whose SHA-256 hash is stored. Service connection only: no Data API access.
-- See docs/security-and-compliance.md section 7b.
-------------------------------------------------------------------------------

create table public.pending_connections (
  id                     uuid primary key default private.uuid_v7(),
  token_hash             text not null unique check (char_length(token_hash) = 64),
  channel                text not null,
  external_account_id    text not null,
  display_name           text not null,
  marketplace            text,
  credentials_ciphertext bytea not null,
  credentials_key_id     text not null,
  created_at             timestamptz not null default now(),
  expires_at             timestamptz not null,
  claimed_at             timestamptz,
  claimed_workspace_id   uuid references public.workspaces(id) on delete set null
);
create index pending_connections_expires_idx on public.pending_connections (expires_at);

alter table public.pending_connections enable row level security;
-- No policies: neither anon nor authenticated may read or write it.
revoke all on public.pending_connections from anon, authenticated;
