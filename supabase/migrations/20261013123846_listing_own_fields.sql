-------------------------------------------------------------------------------
-- Per-listing exceptions. A listing follows the product for title, price and description unless the
-- seller set that field on the marketplace itself, or chose not to send a Mastore edit to that shop.
-- Mastore then leaves the field alone until the seller chooses "Use Mastore's" again.
-- Stock is never an exception: it is one physical count, shared by every listing.
-- See docs/architecture-and-data-model.md, channel_listings.
-------------------------------------------------------------------------------

alter table public.channel_listings
  add column own_fields text[] not null default '{}'
  constraint channel_listings_own_fields_known check (own_fields <@ array['title', 'price', 'description']::text[]);
