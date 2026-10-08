-------------------------------------------------------------------------------
-- Returns ask before restocking. A buyer's return (after dispatch) does not change stock on its
-- own: it lands here as a pending request, and the seller decides whether the item goes back on
-- sale. Cancellations before dispatch still restock automatically through the ledger.
-- See docs/architecture-and-data-model.md section 8.
-------------------------------------------------------------------------------

create table public.return_requests (
  id                  uuid primary key default private.uuid_v7(),
  workspace_id        uuid not null references public.workspaces(id) on delete cascade,
  channel_account_id  uuid not null references public.channel_accounts(id) on delete cascade,
  sku_id              uuid references public.skus(id) on delete set null,
  external_order_id   text not null,
  external_line_id    text not null,
  quantity            integer not null check (quantity > 0),
  reason              text,
  status              text not null default 'pending' check (status in ('pending', 'restocked', 'not_restocked')),
  occurred_at         timestamptz not null,
  decided_at          timestamptz,
  decided_by          uuid references auth.users(id) on delete set null,
  ledger_event_seq    bigint,
  created_at          timestamptz not null default now(),
  unique (channel_account_id, external_order_id, external_line_id)
);
create index return_requests_workspace_pending_idx on public.return_requests (workspace_id, created_at desc) where status = 'pending';

alter table public.return_requests enable row level security;

create policy return_requests_tenant_isolation on public.return_requests for all to authenticated
  using ((select private.is_workspace_member(workspace_id)))
  with check ((select private.is_workspace_member(workspace_id)));

-- Decisions go through the app's server actions (service connection) so the restock is a ledger event.
revoke insert, update, delete on public.return_requests from authenticated;
grant select on public.return_requests to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'return_requests') then
    alter publication supabase_realtime add table public.return_requests;
  end if;
end
$$;
