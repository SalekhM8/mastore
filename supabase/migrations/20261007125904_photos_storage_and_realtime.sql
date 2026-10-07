-------------------------------------------------------------------------------
-- Product photos uploaded from the seller's device, and live updates for open app pages.
-- See docs/architecture-and-data-model.md section 5 (product_photos) and section 12.
-------------------------------------------------------------------------------

-- 1. Storage bucket. Public read: marketplaces (eBay, Etsy, TikTok, Depop) fetch photos by URL.
--    Objects live at <workspace_id>/<product_id>/<uuid>.jpg. Browsers resize and convert to JPEG
--    before upload, so only web image types are accepted.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-photos', 'product-photos', true, 15728640, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- True when the first folder of an object path is a workspace the caller belongs to.
-- Never raises: a malformed path is simply not allowed.
create or replace function private.can_write_workspace_path(object_name text) returns boolean
language plpgsql stable security invoker set search_path = '' as $$
declare
  folder text := (storage.foldername(object_name))[1];
begin
  if folder is null or folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return private.is_workspace_member(folder::uuid);
end
$$;
revoke execute on function private.can_write_workspace_path(text) from public, anon;
grant execute on function private.can_write_workspace_path(text) to authenticated;

-- Insert, select and update are all needed for upsert; delete lets a seller remove a photo.
create policy product_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-photos' and (select private.can_write_workspace_path(name)));
create policy product_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'product-photos' and (select private.can_write_workspace_path(name)));
create policy product_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'product-photos' and (select private.can_write_workspace_path(name)))
  with check (bucket_id = 'product-photos' and (select private.can_write_workspace_path(name)));
create policy product_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-photos' and (select private.can_write_workspace_path(name)));

-- 2. Realtime: open app pages subscribe to these and re-render when a row changes. Realtime
--    applies each table's RLS to every subscriber, so a seller only hears about their workspace.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'sku_stock') then
    alter publication supabase_realtime add table public.sku_stock;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'channel_listings') then
    alter publication supabase_realtime add table public.channel_listings;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'activity_log') then
    alter publication supabase_realtime add table public.activity_log;
  end if;
end
$$;
