import { z } from "zod";
import {
  createProductWithSku,
  findSkuByCode,
  setImportStatus,
  skuCodeRemoved,
  upsertImportedListing,
} from "@/db/catalogue";
import type { ChannelAccountRow } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import { manageImportedListings, skuLastEventSeq } from "@/db/listings";
import { logActivity } from "@/db/ops";
import { CHANNELS, type RemoteListing } from "@/domain/channels/types";
import { inboundKey } from "@/domain/ledger/idempotency";
import { withContext } from "@/lib/log";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { enrichProductFromChannels } from "./enrich";
import { runSoon, withLease } from "./runner";

/**
 * Listing import. Pages through a channel account's live listings and turns each into a product,
 * a SKU, an unmanaged channel listing and a baseline stock event. Nothing is pushed anywhere:
 * managed stays false and sync stays off until the seller turns them on.
 * See docs/architecture-and-data-model.md "Importing 800 existing eBay listings at sign-up".
 */

export const ImportRequestedData = z.object({
  channelAccountId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  channel: z.enum(CHANNELS),
});

export interface ImportSummary {
  pages: number;
  seen: number;
  created: number;
  linked: number;
  baselined: number;
  skipped: number;
}

function skuCodeFor(channel: string, r: RemoteListing): string {
  const own = r.sku?.trim();
  return own && own.length > 0 ? own : `${channel.toUpperCase()}-${r.externalListingId}`;
}

/** Import one page. Returns how many were created or linked. Safe to re-run: every write is an upsert or idempotent. */
export async function importPage(
  row: ChannelAccountRow,
  items: readonly RemoteListing[],
): Promise<Omit<ImportSummary, "pages">> {
  const channel = row.channel;
  const out = { seen: 0, created: 0, linked: 0, baselined: 0, skipped: 0 };
  for (const r of items) {
    out.seen++;
    if (r.status === "draft") {
      out.skipped++;
      continue;
    }
    // One listing that cannot be imported never stops the rest.
    try {
      const done = await importOne(row, r);
      if (done === "skipped") out.skipped++;
      else {
        if (done.created) out.created++;
        else out.linked++;
        if (done.baselined) out.baselined++;
      }
    } catch (e) {
      out.skipped++;
      withContext({ workspaceId: row.workspace_id, channel, channelAccountId: row.id }).error(
        { err: e, externalListingId: r.externalListingId },
        "import listing failed",
      );
    }
  }
  return out;
}

async function importOne(
  row: ChannelAccountRow,
  r: RemoteListing,
): Promise<"skipped" | { created: boolean; baselined: boolean }> {
  const channel = row.channel;
  const code = skuCodeFor(channel, r);
  let skuId: string;
  let created = false;
  let baselined = false;
  const existing = await findSkuByCode(row.workspace_id, code);
  if (existing) {
    skuId = existing.id;
  } else if (await skuCodeRemoved(row.workspace_id, code)) {
    // The seller removed this product in Mastore (which ends it on the marketplace): never bring it back.
    return "skipped";
  } else {
    const made = await createProductWithSku({
      workspaceId: row.workspace_id,
      title: r.title,
      itemType: r.quantity <= 1 ? "unique" : "stocked",
      priceMinor: r.price.amountMinor,
      sku: code,
    });
    skuId = made.skuId;
    created = true;
    // The seller recognises an item by its photo; keep the marketplace's photos from the start.
    for (const [i, url] of r.photoUrls.slice(0, 12).entries()) {
      if (!/^https:\/\//.test(url)) continue;
      await db()`insert into public.product_photos (workspace_id, product_id, position, storage_path)
                 values (${row.workspace_id}, ${made.productId}, ${i}, ${url})`;
    }
  }
  const listing = await upsertImportedListing({
    workspaceId: row.workspace_id,
    channelAccountId: row.id,
    skuId,
    remote: r,
  });
  if (!listing) return "skipped";

  // Baseline stock only for a SKU the ledger has never seen. A SKU already on another channel keeps its
  // ledger quantity; any disagreement shows up as drift for the seller to resolve.
  if ((await skuLastEventSeq(skuId)) === 0 && r.quantity > 0) {
    await applyLedgerEvent({
      workspaceId: row.workspace_id,
      skuId,
      kind: "import_baseline",
      quantityDelta: r.quantity,
      idempotencyKey: inboundKey({
        channel,
        externalAccountId: row.external_account_id,
        resource: "listing",
        resourceId: r.externalListingId,
        action: "baseline",
      }),
      actor: `system:${channel}_import`,
      sourceChannelAccountId: row.id,
      metadata: { external_listing_id: r.externalListingId },
    });
    baselined = true;
  }
  return { created, baselined };
}

/** Whole import, synchronous. Used by the Inngest function step by step and by the inline fallback. */
export async function runImport(row: ChannelAccountRow, maxPages = 200): Promise<ImportSummary | { skipped: string }> {
  const channel = row.channel;
  const label = CHANNEL_LABEL[channel];
  const log = withContext({ workspaceId: row.workspace_id, channel, channelAccountId: row.id });
  const connector = getConnector(channel);
  if (!connector) return { skipped: "no_connector" };
  const loaded = await loadFreshAccount(channel, row.id);
  if (!loaded.ok) {
    await setImportStatus(row.id, {
      state: "failed",
      error: loaded.reason === "refresh_failed" ? "eBay sign-in has expired. Reconnect the account." : loaded.reason,
    });
    return { skipped: loaded.reason };
  }

  const startedAt = new Date().toISOString();
  await setImportStatus(row.id, { state: "running", started_at: startedAt, seen: 0 });
  if (connector.subscribeSellerEvents) {
    const sub = await connector.subscribeSellerEvents(loaded.context);
    log.info({ result: sub.kind }, "seller event subscription");
  }
  const total: ImportSummary = { pages: 0, seen: 0, created: 0, linked: 0, baselined: 0, skipped: 0 };
  let cursor: string | undefined;
  try {
    do {
      const page = await connector.listRemoteListings(loaded.context, cursor);
      if (page.kind !== "ok") {
        const detail =
          page.kind === "terminal" ? page.messageForSeller : page.kind === "retryable" ? page.message : page.kind;
        await setImportStatus(row.id, { state: "failed", started_at: startedAt, error: detail, ...total });
        await logActivity({
          workspaceId: row.workspace_id,
          channelAccountId: row.id,
          level: "error",
          message: `${label}: import stopped. ${detail}`,
        });
        log.warn({ result: page.kind, pages: total.pages }, "import page failed");
        return total;
      }
      const r = await importPage(row, page.value.items);
      total.pages++;
      total.seen += r.seen;
      total.created += r.created;
      total.linked += r.linked;
      total.baselined += r.baselined;
      total.skipped += r.skipped;
      await setImportStatus(row.id, { state: "running", started_at: startedAt, ...total });
      cursor = page.value.nextCursor;
    } while (cursor && total.pages < maxPages);
  } catch (e) {
    await setImportStatus(row.id, {
      state: "failed",
      started_at: startedAt,
      error: "it stopped part-way. Press Import again; anything already imported is kept",
      ...total,
    });
    log.error({ err: e }, "import crashed");
    throw e;
  }
  await setImportStatus(row.id, {
    state: "done",
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    ...total,
  });
  await logActivity({
    workspaceId: row.workspace_id,
    channelAccountId: row.id,
    message: `${label}: imported ${total.seen} listing${total.seen === 1 ? "" : "s"}. ${total.created} new product${total.created === 1 ? "" : "s"}, ${total.linked} matched to existing SKUs. Nothing was pushed.`,
    context: { ...total },
  });
  log.info(total, "import finished");
  // A shop just connected: check straight away what it needs before a first listing.
  const { checkAccountHealth } = await import("./health");
  await checkAccountHealth(row).catch(() => undefined);
  return total;
}

/** An import that has run this long has stopped (functions stop at 300 s); the tick starts it again. */
const IMPORT_STUCK_MS = 15 * 60_000;

/**
 * Starts an import of a shop's listings: marked queued first, then run after the response. If that
 * run is lost, the job runner's tick finds it queued within a minute (resumeImports). One import per
 * shop at a time. Used when a shop is connected and when the seller presses Import.
 */
export async function requestImport(input: z.input<typeof ImportRequestedData>): Promise<"queued" | "ran"> {
  const data = ImportRequestedData.parse(input);
  await setImportStatus(data.channelAccountId, { state: "queued", queued_at: new Date().toISOString() });
  return runSoon(`import:${data.channelAccountId}`, () => runImportOnce(data.channelAccountId));
}

/** Runs the shop's import unless one is already running. */
export async function runImportOnce(channelAccountId: string): Promise<ImportSummary | { skipped: string }> {
  const { getChannelAccount } = await import("@/db/channel-accounts");
  const r = await withLease(`import:${channelAccountId}`, IMPORT_STUCK_MS, async () => {
    const row = await getChannelAccount(channelAccountId);
    if (!row) return { skipped: "no_account" };
    return runImport(row as ChannelAccountRow);
  });
  return r.ran ? r.value : { skipped: "already_running" };
}

/** Imports that were asked for but never started, or stopped part-way. For the job runner's tick. */
export async function resumeImports(): Promise<number> {
  const rows = await db()<{ id: string }[]>`
    select id from public.channel_accounts
    where deleted_at is null and status in ('healthy','degraded','connecting')
      and ((account_settings->'import'->>'state' = 'queued'
            and (account_settings->'import'->>'queued_at')::timestamptz < now() - interval '1 minute')
        or (account_settings->'import'->>'state' = 'running'
            and (account_settings->'import'->>'started_at')::timestamptz
                < now() - make_interval(secs => ${IMPORT_STUCK_MS / 1000})))
    limit 10`;
  for (const r of rows) await runImportOnce(r.id);
  return rows.length;
}

async function announceAdded(row: ChannelAccountRow, added: number): Promise<void> {
  if (added <= 0) return;
  if (row.sync_enabled) await manageImportedListings(row.workspace_id, row.id);
  const label = CHANNEL_LABEL[row.channel];
  await logActivity({
    workspaceId: row.workspace_id,
    channelAccountId: row.id,
    message: `${label}: ${added} new listing${added === 1 ? "" : "s"} found on ${label} and added to Products.${row.sync_enabled ? ` Sync is on, so Mastore now manages ${added === 1 ? "it." : "them."}` : ""}`,
  });
}

/** A channel announced one listing Mastore has not seen (eBay ItemListed): import just that one. */
export async function importOneListing(
  row: ChannelAccountRow,
  externalListingId: string,
): Promise<{ added: number } | { skipped: string }> {
  const connector = getConnector(row.channel);
  if (!connector?.getRemoteListing) return { skipped: "unsupported" };
  const loaded = await loadFreshAccount(row.channel, row.id);
  if (!loaded.ok) return { skipped: loaded.reason };
  const r = await connector.getRemoteListing(loaded.context, externalListingId);
  if (r.kind !== "ok") return { skipped: r.kind };
  if (r.value.status !== "active") return { skipped: "not_active" };
  const out = await importPage(row, [r.value]);
  const added = out.created + out.linked;
  // A product the seller just made on the marketplace arrives complete: description, brand, barcode.
  if (out.created > 0) {
    const sku = await findSkuByCode(row.workspace_id, skuCodeFor(row.channel, r.value));
    if (sku) await enrichProductFromChannels(row.workspace_id, sku.product_id).catch(() => undefined);
  }
  await announceAdded(row, added);
  return { added };
}

/**
 * New-listing discovery for channels that do not announce new listings (Etsy has order webhooks
 * only), and an hourly safety net for those that do. Imports only listings Mastore has not seen.
 * Etsy pages are sorted newest-updated first, so one page every two minutes is enough.
 */
export async function discoverNewListings(
  row: ChannelAccountRow,
  maxPages: number,
): Promise<{ added: number; seen: number } | { skipped: string }> {
  const connector = getConnector(row.channel);
  if (!connector) return { skipped: "no_connector" };
  const loaded = await loadFreshAccount(row.channel, row.id);
  if (!loaded.ok) return { skipped: loaded.reason };
  const known = new Set(
    (
      await db()<{ external_listing_id: string }[]>`
        select external_listing_id from public.channel_listings where channel_account_id = ${row.id}`
    ).map((r) => r.external_listing_id),
  );
  let cursor: string | undefined;
  let pages = 0;
  let seen = 0;
  let added = 0;
  do {
    const page = await connector.listRemoteListings(loaded.context, cursor);
    if (page.kind !== "ok") return { skipped: page.kind };
    pages++;
    seen += page.value.items.length;
    const fresh = page.value.items.filter((i) => !known.has(i.externalListingId));
    if (fresh.length > 0) {
      const r = await importPage(row, fresh);
      added += r.created + r.linked;
    }
    cursor = page.value.nextCursor;
  } while (cursor && pages < maxPages);
  await announceAdded(row, added);
  return { added, seen };
}

/** Etsy has no listing webhooks: newest page every 2 minutes. Elsewhere: a full hourly sweep as a net. */
export const DISCOVERY: Record<(typeof CHANNELS)[number], { cron: string; pages: number }> = {
  etsy: { cron: "*/2 * * * *", pages: 1 },
  ebay: { cron: "17 * * * *", pages: 50 },
  amazon: { cron: "19 * * * *", pages: 50 },
  tiktok: { cron: "21 * * * *", pages: 50 },
  depop: { cron: "23 * * * *", pages: 50 },
  onbuy: { cron: "25 * * * *", pages: 50 },
  vinted: { cron: "27 * * * *", pages: 50 },
  storefront: { cron: "29 * * * *", pages: 50 },
  shopify: { cron: "31 * * * *", pages: 50 },
  woocommerce: { cron: "33 * * * *", pages: 50 },
};

/** One scheduled look for new listings on a channel, shop by shop. */
export async function discoverListingsForChannel(channel: (typeof CHANNELS)[number]): Promise<Record<string, unknown>> {
  const accounts = await db()<ChannelAccountRow[]>`
    select * from public.channel_accounts
    where channel = ${channel} and deleted_at is null and status in ('healthy','degraded')
      and not exists (select 1 from public.workspaces sw where sw.id = channel_accounts.workspace_id and sw.settings ? 'sync_stopped_at')`;
  const results: Record<string, unknown> = {};
  for (const a of accounts) results[a.id] = await discoverNewListings(a, DISCOVERY[channel].pages);
  return results;
}
