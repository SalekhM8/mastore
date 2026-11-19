import type { AccountContext } from "@/connectors/contract";
import { type ChannelAccountRow, listAccountsForPull, touchAccount } from "@/db/channel-accounts";
import { db, json } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import {
  listingsWithDetailPushPending,
  listingsWithStockPushPending,
  listManagedListings,
  recordChannelEditFollowed,
  recordRemoteQuantity,
  toListingRef,
} from "@/db/listings";
import {
  getConnectorSwitch,
  logActivity,
  productTitleForSku,
  raiseIncident,
  resolveIncidents,
  resolveLinkedUnmatchedSales,
} from "@/db/ops";
import { enqueueStockJob } from "@/db/push-jobs";
import type { Channel, NormalisedInbound } from "@/domain/channels/types";
import { bufferFor, onHandFromShown, shownQuantity } from "@/domain/ledger/buffer";
import { withContext } from "@/lib/log";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { followListingDetails } from "./follow-details";
import { otherMarketplaces, processInbound } from "./inbound";
import { requestPushesOrRun } from "./push";

/**
 * Reconciliation: the safety net under best-effort webhooks.
 * See docs/reliability-and-operations.md section 5.
 */

const ORDER_OVERLAP_MS = 10 * 60_000;
const FIRST_POLL_LOOKBACK_MS = 24 * 60 * 60_000;
const MAX_DRIFT_RATIO = 0.05;

export async function pollOrdersForAccount(
  row: ChannelAccountRow,
): Promise<{ pages: number; events: number } | { skipped: string }> {
  const channel = row.channel;
  const connector = getConnector(channel);
  if (!connector) return { skipped: "no_connector" };
  const loaded = await loadFreshAccount(channel, row.id);
  if (!loaded.ok) return { skipped: loaded.reason };
  const log = withContext({ workspaceId: row.workspace_id, channel, channelAccountId: row.id });

  const lastPoll =
    typeof row.account_settings.last_orders_poll_at === "string"
      ? Date.parse(row.account_settings.last_orders_poll_at)
      : Number.NaN;
  const since = new Date(
    (Number.isNaN(lastPoll) ? Date.now() - FIRST_POLL_LOOKBACK_MS : lastPoll) - ORDER_OVERLAP_MS,
  ).toISOString();
  const startedAt = new Date().toISOString();

  const all: NormalisedInbound[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = await connector.pullOrders(loaded.context, since, cursor);
    if (page.kind !== "ok") {
      log.warn({ result: page.kind }, "order poll failed");
      return { skipped: page.kind };
    }
    all.push(...page.value.items);
    cursor = page.value.nextCursor;
    pages++;
  } while (cursor && pages < 50);

  // Hearing from the marketplace counts, whether it pushed (webhook) or Mastore asked (this poll).
  await touchAccount(row.id, "inbound");
  const summary = await processInbound(row, all, "poll");
  if (summary.applied > 0) {
    log.warn({ applied: summary.applied }, "order poll found sales the webhook never delivered");
  }
  // Returns are reported apart from orders on some channels (eBay). Look back 45 days: a return can be
  // opened weeks after the sale, and return requests are idempotent.
  if (connector.pullReturns) {
    const since45 = new Date(Date.now() - 45 * 86400_000).toISOString();
    const r = await connector.pullReturns(loaded.context, since45);
    if (r.kind === "ok" && r.value.length) await processInbound(row, r.value, "poll");
  }
  await collectReportReturns(row, connector, loaded.context, log);
  await db()`update public.channel_accounts set account_settings = account_settings || ${json(db(), { last_orders_poll_at: startedAt })} where id = ${row.id}`;
  return { pages, events: all.length };
}

const RETURNS_REPORT_EVERY_MS = 4 * 60 * 60_000;

/**
 * Report-based returns (Amazon): a report requested on one poll is collected on a later one. The
 * pending report id and the last request time live in account_settings.returns_report.
 */
async function collectReportReturns(
  row: ChannelAccountRow,
  connector: NonNullable<ReturnType<typeof getConnector>>,
  account: AccountContext,
  log: ReturnType<typeof withContext>,
): Promise<void> {
  if (!connector.requestReturnsReport || !connector.collectReturnsReport) return;
  const state = (row.account_settings.returns_report ?? {}) as { report_id?: string; requested_at?: string };
  const save = (value: Record<string, unknown>) =>
    db()`update public.channel_accounts set account_settings = account_settings || ${json(db(), { returns_report: value })} where id = ${row.id}`;
  if (state.report_id) {
    const r = await connector.collectReturnsReport(account, state.report_id);
    if (r.kind !== "ok") {
      log.warn({ result: r.kind }, "returns report collect failed");
      return;
    }
    if (r.value.state === "pending") return;
    if (r.value.state === "done" && r.value.items.length) await processInbound(row, r.value.items, "poll");
    if (r.value.state === "failed") log.warn({ reportId: state.report_id }, "returns report failed on the channel");
    await save({ requested_at: state.requested_at ?? null });
    return;
  }
  const last = state.requested_at ? Date.parse(state.requested_at) : Number.NaN;
  if (!Number.isNaN(last) && Date.now() - last < RETURNS_REPORT_EVERY_MS) return;
  const since45 = new Date(Date.now() - 45 * 86400_000).toISOString();
  const r = await connector.requestReturnsReport(account, since45);
  if (r.kind !== "ok") {
    log.warn({ result: r.kind }, "returns report request failed");
    return;
  }
  await save({ report_id: r.value.reportId, requested_at: new Date().toISOString() });
}

export async function reconcileListingsForAccount(
  row: ChannelAccountRow,
  opts: { details?: boolean } = {},
): Promise<{ checked: number; drift: number; corrected: number; followed: number } | { skipped: string }> {
  const channel = row.channel;
  const label = CHANNEL_LABEL[channel];
  const connector = getConnector(channel);
  if (!connector) return { skipped: "no_connector" };
  const loaded = await loadFreshAccount(channel, row.id);
  if (!loaded.ok) return { skipped: loaded.reason };
  const log = withContext({ workspaceId: row.workspace_id, channel, channelAccountId: row.id });

  // A sale on a listing that has since been linked to a product is no longer a loose end.
  await resolveLinkedUnmatchedSales(row.workspace_id, row.id);
  let listings = await listManagedListings(row.id);
  if (listings.length === 0) {
    // Nothing kept in sync here any more, so no counts can differ.
    await resolveIncidents({ workspaceId: row.workspace_id, kind: "drift", channelAccountId: row.id });
    return { checked: 0, drift: 0, corrected: 0, followed: 0 };
  }
  const remote = await connector.pullListingQuantities(loaded.context, listings.map(toListingRef));
  if (remote.kind !== "ok") return { skipped: remote.kind };

  // A listing whose live quantity differs from what Mastore last pushed was changed on the channel
  // (by the seller, or by a sale). Pull this account's orders first so a sale is recorded as a sale;
  // whatever difference is left after that is a seller edit, and Mastore follows it.
  // What each listing should show: the real count less this shop's hold-back (stocked items only).
  const held = bufferFor(channel, row.account_settings.defaults as Record<string, unknown> | undefined);
  const expected = (l: (typeof listings)[number]) => shownQuantity(l.desired_quantity, held, l.item_type);
  // What the shop last showed as far as Mastore knows: what Mastore last sent, or, for a listing
  // imported and never pushed since, the count last read from the shop (the import's, then each
  // check's). Without that fallback a seller's edit to an untouched imported listing was never
  // followed, and Mastore's count could be pushed over it.
  const lastKnown = (l: (typeof listings)[number]) =>
    l.pushed_quantity !== null
      ? Number(l.pushed_quantity)
      : l.remote_quantity !== null
        ? Number(l.remote_quantity)
        : null;
  const changedOnChannel = (l: (typeof listings)[number], q: number) => {
    const known = lastKnown(l);
    return known !== null && q !== known && q !== expected(l);
  };
  if (
    listings.some((l) => {
      const q = remote.value.get(l.external_listing_id);
      return q !== undefined && changedOnChannel(l, q);
    })
  ) {
    await pollOrdersForAccount(row);
    listings = await listManagedListings(row.id);
  }

  const stockPending = await listingsWithStockPushPending(row.id);
  const drifted: typeof listings = [];
  let followed = 0;
  const followJobs: string[] = [];
  for (const l of listings) {
    const q = remote.value.get(l.external_listing_id);
    if (q === undefined) continue;
    await recordRemoteQuantity(l.id, q);
    // A push not yet applied. An imported listing Mastore has never pushed to has applied nothing
    // (seq 0), which is not a push on its way: only a queued update makes it one. Without that, such a
    // listing was skipped by every check for good, its edits never followed and its drift never fixed.
    const inFlight =
      Number(l.applied_ledger_seq) !== Number(l.last_event_seq) &&
      (l.pushed_quantity !== null || stockPending.has(l.id));
    if (q === expected(l) || inFlight || !l.sku_id) continue;
    if (changedOnChannel(l, q)) {
      const result = await applyLedgerEvent({
        workspaceId: row.workspace_id,
        skuId: l.sku_id,
        kind: "manual_adjust",
        quantityDelta: onHandFromShown(q, held, l.item_type) - l.on_hand,
        idempotencyKey: `${channel}:${row.external_account_id}:listing:${l.external_listing_id}:poll-edit:${lastKnown(l)}->${q}:${l.last_event_seq}`,
        actor: `system:${channel}_edit`,
        sourceChannelAccountId: row.id,
        metadata: { remote_quantity: q, previous_on_hand: l.on_hand, source: "listing_poll" },
      });
      await recordChannelEditFollowed(l.id, q, Number(result.event_seq), Number(result.on_hand));
      if (!result.duplicate) {
        followed++;
        followJobs.push(...result.job_ids);
        await logActivity({
          workspaceId: row.workspace_id,
          channelAccountId: row.id,
          skuId: l.sku_id,
          message: `${label}: ${(await productTitleForSku(l.sku_id)) ?? l.title_snapshot ?? "a listing"} changed to ${q} on ${label}. Mastore followed it: stock now ${result.on_hand}, ${otherMarketplaces(result.job_ids.length)}.`,
          context: { event_seq: result.event_seq, source: "listing_poll" },
        });
      }
      continue;
    }
    drifted.push({ ...l, remote_quantity: q });
  }
  if (followJobs.length) await requestPushesOrRun(followJobs);

  // Price and title edits made on the marketplace. TikTok, Amazon and Etsy send no message for them,
  // so each live listing is read here; an edit becomes that listing's own (shown in Mastore, never
  // overwritten). Listings with a Mastore edit on its way are skipped until it lands.
  if (DETAILS_CHECK.has(channel) && connector.snapshotListing && opts.details !== false) {
    const busy = await listingsWithDetailPushPending(row.id);
    const due = listings.filter((l) => l.status === "active" && !busy.has(l.id)).slice(0, DETAILS_PER_RUN);
    for (const l of due) {
      const snap = await connector.snapshotListing(loaded.context, toListingRef(l));
      if (snap.kind !== "ok") continue;
      await followListingDetails({
        workspaceId: row.workspace_id,
        accountId: row.id,
        channel,
        listing: l,
        live: { priceMinor: snap.value.priceMinor, title: snap.value.title },
        source: "listing_poll",
      });
    }
  }

  await resolveLinkedUnmatchedSales(row.workspace_id, row.id);

  if (drifted.length / listings.length > MAX_DRIFT_RATIO && drifted.length > 2) {
    // One problem per shop while it lasts: this check runs every few minutes.
    const incident = await raiseIncident({
      workspaceId: row.workspace_id,
      kind: "drift",
      severity: 2,
      channelAccountId: row.id,
      details: {
        drifted: drifted.length,
        checked: listings.length,
        auto_correct: false,
        examples: drifted.slice(0, 10).map((l) => ({
          title: l.title_snapshot ?? l.external_listing_id,
          shows: l.remote_quantity,
          should: expected(l),
        })),
      },
    });
    if (incident.fresh)
      await logActivity({
        workspaceId: row.workspace_id,
        channelAccountId: row.id,
        level: "error",
        message: `${label} shows a different stock count from Mastore on ${drifted.length} of ${listings.length} listings. So many at once can mean Mastore's counts are wrong, so it has not changed them on ${label}. Compare them on Updates, correct any wrong count on the product in Mastore, and this clears once they agree.`,
      });
    log.error({ drifted: drifted.length, checked: listings.length }, "drift above threshold; not correcting");
    return { checked: listings.length, drift: drifted.length, corrected: 0, followed };
  }

  // Few enough to correct: any earlier "too many differ" problem on this shop is over.
  await resolveIncidents({ workspaceId: row.workspace_id, kind: "drift", channelAccountId: row.id });
  const jobIds: string[] = [];
  for (const l of drifted) {
    const remoteQty = l.remote_quantity ?? 0;
    const dangerous = remoteQty > expected(l); // marketplace can oversell
    const id = await enqueueStockJob({
      workspaceId: row.workspace_id,
      channelAccountId: row.id,
      channelListingId: l.id,
      quantity: l.item_type === "unique" && l.on_hand <= 0 ? 0 : l.desired_quantity,
      ledgerSeq: Number(l.last_event_seq),
      priority: dangerous ? 0 : 3,
      kind: l.item_type === "unique" && l.on_hand <= 0 ? "delist" : "stock",
    });
    jobIds.push(id);
    // Mastore puts this right by itself, so it is only a warning when the marketplace offered more
    // than is really in stock; showing the held-back unit is routine.
    await logActivity({
      workspaceId: row.workspace_id,
      channelAccountId: row.id,
      skuId: l.sku_id,
      level: remoteQty > l.desired_quantity ? "warn" : "info",
      message: `${label} showed ${remoteQty} of ${l.title_snapshot ?? l.external_listing_id} instead of ${expected(l)}${expected(l) !== l.desired_quantity ? ` (${l.desired_quantity} in stock, ${l.desired_quantity - expected(l)} held back on ${label})` : ""}. Mastore is correcting it, nothing for you to do.`,
      context: { listing_id: l.id },
    });
  }
  await requestPushesOrRun(jobIds);
  return { checked: listings.length, drift: drifted.length, corrected: jobIds.length, followed };
}

export const ORDER_POLL_CRON: Record<Channel, string> = {
  ebay: "*/5 * * * *",
  // Amazon's getOrders allows one call a minute per seller; two minutes keeps a margin for Check now.
  amazon: "*/2 * * * *",
  tiktok: "*/5 * * * *",
  depop: "*/10 * * * *",
  etsy: "*/30 * * * *",
  onbuy: "*/10 * * * *",
  vinted: "*/10 * * * *",
  storefront: "*/10 * * * *",
  shopify: "*/10 * * * *",
  woocommerce: "*/10 * * * *",
};
/** Channels read more often than their price and title need: details are read on the half hour only. */
const DETAILS_HALF_HOURLY = new Set<Channel>(["amazon", "etsy"]);
/** Channels whose price and title edits are only seen by reading the listing. */
const DETAILS_CHECK = new Set<Channel>(["tiktok", "amazon", "etsy", "storefront", "shopify", "woocommerce"]);
/** Listings read per account per run; the rest are read on the next run. */
const DETAILS_PER_RUN = 60;

export const LISTING_POLL_CRON: Record<Channel, string> = {
  // eBay's ItemRevised notifications are not reliable enough to carry seller edits alone.
  ebay: "*/10 * * * *",
  // Every 5 minutes: Amazon sends Mastore nothing when the seller changes stock in Seller Central (its
  // notifications need an AWS forwarder that is not set up yet), so reading is the only way to see it.
  amazon: "*/5 * * * *",
  tiktok: "*/30 * * * *",
  depop: "0 */6 * * *",
  // Every 5 minutes, one request per hundred listings: Etsy sends nothing when the seller edits stock.
  etsy: "*/5 * * * *",
  onbuy: "0 */12 * * *",
  vinted: "0 */6 * * *",
  storefront: "0 */6 * * *",
  // Every 10 minutes: Shopify and WooCommerce stock events cannot be told apart from a sale's own stock
  // drop, so they are not followed. A hand edit in the store's admin is seen here instead, after this
  // account's orders have been pulled, so a sale is never also counted as an edit.
  shopify: "*/10 * * * *",
  woocommerce: "*/10 * * * *",
};

/** One scheduled order check for a channel: every connected shop, one after another. */
export async function pollOrdersForChannel(channel: Channel): Promise<Record<string, unknown>> {
  const sw = await getConnectorSwitch(channel);
  if (!sw.pull_enabled) return { skipped: "kill_switch" };
  const results: Record<string, unknown> = {};
  for (const a of await listAccountsForPull(channel)) {
    results[a.id] = await pollOrdersForAccount(a as ChannelAccountRow);
  }
  return results;
}

/** One scheduled listing check for a channel. Price and title are read on the half hour; stock every run. */
export async function reconcileListingsForChannel(
  channel: Channel,
  now = new Date(),
): Promise<Record<string, unknown>> {
  const sw = await getConnectorSwitch(channel);
  if (!sw.pull_enabled) return { skipped: "kill_switch" };
  const details = !DETAILS_HALF_HOURLY.has(channel) || now.getUTCMinutes() % 30 < 5;
  const results: Record<string, unknown> = {};
  for (const a of await listAccountsForPull(channel)) {
    results[a.id] = await reconcileListingsForAccount(a as ChannelAccountRow, { details });
  }
  return results;
}
