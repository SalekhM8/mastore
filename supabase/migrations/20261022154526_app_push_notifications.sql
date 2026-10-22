-------------------------------------------------------------------------------
-- Phone app push notifications (docs/mobile-app.md section 2, "Push notifications").
--
-- app_devices: a phone's Expo push token, per signed-in user and workspace (a phone registers for
-- the workspace it is showing). Nothing else about the phone is kept. A token the push service says
-- is no longer registered is deleted.
--
-- app_notification_settings: per user and workspace, which kinds are off and the quiet hours
-- (UK time; "sold twice" and "disconnected" still come through, as the spec says).
--
-- Both are written and read only by the server (the app API), after it has checked the user's
-- token and membership: no Data API access, like pending_connections.
-------------------------------------------------------------------------------

create table public.app_devices (
  id            uuid primary key default private.uuid_v7(),
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  token         text not null check (char_length(token) between 10 and 200),
  platform      text not null check (platform in ('ios', 'android')),
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  unique (workspace_id, token)
);
create index app_devices_user_idx on public.app_devices (user_id);
-- A token moves to the workspace and user now showing on that phone (src/db/app-devices.ts).
create index app_devices_token_idx on public.app_devices (token);

alter table public.app_devices enable row level security;
-- No policies: neither anon nor authenticated may read or write it.
revoke all on public.app_devices from anon, authenticated;

create table public.app_notification_settings (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  off           text[] not null default '{}',
  quiet         boolean not null default true,
  quiet_start   smallint not null default 22 check (quiet_start between 0 and 23),
  quiet_end     smallint not null default 7 check (quiet_end between 0 and 23),
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, user_id),
  constraint app_notification_settings_kinds check (
    off <@ array['sale', 'oversell', 'cancel_request', 'disconnected', 'update_stopped', 'return', 'listing_live']::text[]
  )
);

alter table public.app_notification_settings enable row level security;
revoke all on public.app_notification_settings from anon, authenticated;
