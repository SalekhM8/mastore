-------------------------------------------------------------------------------
-- Plans (Starter / Growth / Pro), where a workspace came from, lifecycle emails and survey answers.
-- Also closes a hole: owners could update their own workspace row through the Data API, including
-- billing_status and feature_flags.billing_exempt. Billing columns are now written only by the
-- server (service connection) from verified Stripe events.
-- See docs/master-plan.md section 3 and docs/architecture-and-data-model.md section 1.
-------------------------------------------------------------------------------

alter table public.workspaces
  add column plan text not null default 'growth' check (plan in ('starter','growth','pro')),
  add column billing_interval text check (billing_interval in ('month','year')),
  add column signup_source text check (char_length(signup_source) between 1 and 64);

comment on column public.workspaces.plan is
  'The plan Stripe last confirmed. A trial without a subscription is treated as Growth by the app.';
comment on column public.workspaces.signup_source is
  'The ?src= tag on the first visit (e.g. tt-mastore), for the Monday scoreboard. Never personal data.';

-- Only the name is editable from the browser. Everything else goes through server code.
revoke update on public.workspaces from authenticated;
grant update (name) on public.workspaces to authenticated;

-- Members are added and removed by server actions (invites, seat limits), never directly.
drop policy workspace_members_manage on public.workspace_members;
revoke insert, update, delete on public.workspace_members from authenticated;

-------------------------------------------------------------------------------
-- Lifecycle emails: one row per email per workspace, so a retry never sends twice.
-------------------------------------------------------------------------------
create table public.email_sends (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind         text not null check (char_length(kind) between 1 and 64),
  sent_at      timestamptz not null default now(),
  primary key (workspace_id, kind)
);

alter table public.email_sends enable row level security;
create policy email_sends_select on public.email_sends for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));
revoke insert, update, delete on public.email_sends from authenticated;
grant select on public.email_sends to authenticated;

-------------------------------------------------------------------------------
-- One-click survey answers: "how disappointed" and "what stopped you".
-------------------------------------------------------------------------------
create table public.feedback_answers (
  id           uuid primary key default private.uuid_v7(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id      uuid references auth.users(id) on delete set null,
  question     text not null check (question in ('disappointment','exit')),
  answer       text not null check (answer in (
                 'very','somewhat','not',
                 'price','missing','bug','not_needed')),
  asked_at     text not null check (asked_at in ('trial_day_10','paid_day_30','trial_ended')),
  created_at   timestamptz not null default now(),
  unique (workspace_id, question, asked_at)
);
create index feedback_answers_created_idx on public.feedback_answers (created_at desc);

alter table public.feedback_answers enable row level security;
create policy feedback_answers_select on public.feedback_answers for select to authenticated
  using ((select private.is_workspace_member(workspace_id)));
revoke insert, update, delete on public.feedback_answers from authenticated;
grant select on public.feedback_answers to authenticated;
