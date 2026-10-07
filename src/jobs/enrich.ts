import { db, json } from "@/db/client";
import { type ChannelListingRow, toListingRef } from "@/db/listings";
import { logActivity } from "@/db/ops";
import type { Channel } from "@/domain/channels/types";
import { withContext } from "@/lib/log";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";

/**
 * Imports carry only what a channel's listing index returns (title, price, quantity). The rest of a
 * product (description, photos, brand, barcode) is read from one of its channel listings the first
 * time it is needed, and only fills fields that are still empty. Never overwrites what the seller set.
 */

interface Gap {
  product_id: string;
  workspace_id: string;
  sku_id: string;
  description: string;
  brand: string | null;
  barcode: string | null;
  photos: number;
  attributes: Record<string, unknown>;
}

export async function enrichProductFromChannels(
  workspaceId: string,
  productId: string,
): Promise<{ filled: string[] } | { skipped: string }> {
  const sql = db();
  const [p] = await sql<Gap[]>`
    select p.id as product_id, p.workspace_id, s.id as sku_id, p.description, p.brand, s.barcode, p.attributes,
           (select count(*)::int from public.product_photos ph where ph.product_id = p.id) as photos
    from public.products p join public.skus s on s.product_id = p.id and s.deleted_at is null
    where p.id = ${productId} and p.workspace_id = ${workspaceId} and p.deleted_at is null limit 1`;
  if (!p) return { skipped: "not_found" };
  if (p.attributes.details_imported_at) return { skipped: "already_imported" };
  const missing = !p.description.trim() || p.photos === 0 || !p.brand || !p.barcode;
  if (!missing) return { skipped: "complete" };

  const listings = await sql<(ChannelListingRow & { channel: Channel })[]>`
    select cl.*, a.channel from public.channel_listings cl join public.channel_accounts a on a.id = cl.channel_account_id
    where cl.sku_id = ${p.sku_id} and a.deleted_at is null and cl.external_listing_id not like 'pending:%'
    order by cl.created_at`;
  for (const l of listings) {
    const connector = getConnector(l.channel);
    if (!connector?.getListingDetails) continue;
    const loaded = await loadFreshAccount(l.channel, l.channel_account_id);
    if (!loaded.ok) continue;
    const r = await connector.getListingDetails(loaded.context, toListingRef(l));
    if (r.kind !== "ok") {
      withContext({ workspaceId, channel: l.channel, channelAccountId: l.channel_account_id }).warn(
        { result: r.kind },
        "listing details fetch failed",
      );
      continue;
    }
    const d = r.value;
    const filled: string[] = [];
    if (!p.description.trim() && d.description) filled.push("description");
    if (!p.brand && d.brand) filled.push("brand");
    if (!p.barcode && d.barcode) filled.push("barcode");
    if (p.photos === 0 && d.photoUrls.length > 0) filled.push("photos");
    await sql.begin(async (tx) => {
      await tx`
        update public.products set
          description = case when trim(description) = '' then ${d.description ?? ""} else description end,
          brand = coalesce(brand, ${d.brand ?? null}),
          attributes = attributes || ${json(tx, { details_imported_at: new Date().toISOString(), details_source: l.channel })}
        where id = ${p.product_id}`;
      if (!p.barcode && d.barcode) await tx`update public.skus set barcode = ${d.barcode} where id = ${p.sku_id}`;
      if (p.photos === 0) {
        for (const [i, url] of d.photoUrls.slice(0, 24).entries()) {
          await tx`insert into public.product_photos (workspace_id, product_id, position, storage_path) values (${workspaceId}, ${p.product_id}, ${i}, ${url})`;
        }
      }
    });
    if (filled.length > 0) {
      await logActivity({
        workspaceId,
        skuId: p.sku_id,
        message: `${CHANNEL_LABEL[l.channel]}: imported ${filled.join(", ")} for this product.`,
      });
    }
    return { filled };
  }
  return { skipped: "no_source" };
}
