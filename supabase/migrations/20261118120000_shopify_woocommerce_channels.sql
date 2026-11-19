-------------------------------------------------------------------------------
-- Two new channels: `shopify` and `woocommerce`, a seller's own Shopify store and WooCommerce site.
--
-- `storefront` stays Wix's (the slot predates the platform choice and Wix sites are connected to it).
-- Shopify and WooCommerce are their own channels rather than more platforms in that one slot: each
-- has its own connector, push limits, poll schedules and kill switch, all of which are keyed by
-- channel, and a seller may run more than one kind of website. See
-- docs/architecture-and-data-model.md section 6 and the decisions log.
--
-- Widens the three channel check constraints (channel_accounts, webhook_events, connector_switches)
-- and adds the kill-switch rows. No table is created, so no RLS changes; existing rows are untouched.
-- The constraints were declared inline, so their names are Postgres's defaults; each is found by its
-- table and definition rather than assumed.
-------------------------------------------------------------------------------

do $$
declare
  r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'c'
      and c.conrelid in ('public.channel_accounts'::regclass, 'public.webhook_events'::regclass, 'public.connector_switches'::regclass)
      and pg_get_constraintdef(c.oid) like '%''storefront''%'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

alter table public.channel_accounts
  add constraint channel_accounts_channel_check
  check (channel in ('ebay','amazon','tiktok','vinted','depop','etsy','onbuy','storefront','shopify','woocommerce'));

alter table public.webhook_events
  add constraint webhook_events_channel_check
  check (channel in ('ebay','amazon','tiktok','vinted','depop','etsy','onbuy','storefront','shopify','woocommerce','stripe'));

alter table public.connector_switches
  add constraint connector_switches_channel_check
  check (channel in ('ebay','amazon','tiktok','vinted','depop','etsy','onbuy','storefront','shopify','woocommerce'));

insert into public.connector_switches (channel)
values ('shopify'), ('woocommerce')
on conflict (channel) do nothing;
