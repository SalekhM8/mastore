-------------------------------------------------------------------------------
-- Background jobs run by Mastore itself, woken by Supabase (docs/reliability-and-operations.md
-- section 3). Replaces Inngest.
--
-- pg_cron calls private.request_jobs_tick() once a minute. It reads the app's address and a shared
-- secret from Vault and posts to /api/jobs/tick with pg_net. Without both secrets (local Supabase,
-- CI) it does nothing, so a database without them never calls anywhere.
--
-- private.job_runs: one row per scheduled job or queue lane. A lease (locked_until) stops two runs of
-- the same job at once; last_slot is the scheduled time it last finished. Not tenant data: it names
-- jobs, never workspaces, and only the server reads it.
--
-- webhook_events gains process_attempts and retry_after so the runner can pick up receipts whose
-- processing never started or failed, and leave ones that are waiting (kill switch, sync stopped)
-- alone for a while instead of trying them every minute.
-------------------------------------------------------------------------------

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create table private.job_runs (
  name             text primary key check (char_length(name) between 1 and 120),
  locked_until     timestamptz,
  lease_token      uuid,
  last_slot        timestamptz,
  slot_attempts    smallint not null default 0,
  last_started_at  timestamptz,
  last_finished_at timestamptz,
  last_ok          boolean,
  last_error       text check (char_length(last_error) <= 500),
  updated_at       timestamptz not null default now()
);
alter table private.job_runs enable row level security;
-- No policies: neither anon nor authenticated may read or write it.
revoke all on private.job_runs from public, anon, authenticated;

alter table public.webhook_events
  add column process_attempts smallint not null default 0,
  add column retry_after timestamptz;

create or replace function private.request_jobs_tick() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'jobs_tick_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'jobs_tick_secret';
  if v_url is null or v_secret is null then
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('at', now()),
    headers := jsonb_build_object('content-type', 'application/json', 'authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 10000
  );
end;
$$;
revoke all on function private.request_jobs_tick() from public, anon, authenticated;

-- Same name again updates the job rather than adding a second one.
select cron.schedule('mastore-jobs-tick', '* * * * *', 'select private.request_jobs_tick()');
