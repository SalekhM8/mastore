import type { ChannelAccountRow } from "@/db/channel-accounts";
import { setAccountStatus } from "@/db/channel-accounts";
import { db } from "@/db/client";
import { applyLedgerEvent } from "@/db/ledger";
import {
  findListingByExternalId,
  itemTypeForSku,
  listingsForSkuOnAccount,
  recordDesiredQuantity,
  recordListingStatus,
  recordRemoteQuantity,
  recordSaleOnOwnShop,
  toListingRef,
} from "@/db/listings";
import { logActivity, raiseIncident } from "@/db/ops";
import { enqueueStockJob } from "@/db/push-jobs";
import { createReturnRequest } from "@/db/returns";
import type { Channel, NormalisedInbound } from "@/domain/channels/types";
import { bufferFor, onHandFromShown, shownQuantity } from "@/domain/ledger/buffer";
import { planInbound } from "@/domain/ledger/inbound";
import { withContext } from "@/lib/log";
import { CHANNEL_LABEL, getConnector } from "./connectors";
import { loadFreshAccount } from "./credentials";
import { followListingDetails } from "./follow-details";
import { importOneListing } from "./import";
import { requestPushesOrRun } from "./push";

/**
 * Shared by webhook ingest and the order poll: takes normalised inbound events for one account
 * and drives the ledger. Whether an event came by webhook or poll makes no difference here,
 * which is what makes reconciliation a true safety net.
 */

export interface InboundSummary {
  applied: number;
  duplicates: number;
  unmatched: number;
  ignored: number;
  jobsRequested: number;
  oversells: number;
}

async function currentOnHand(skuId: string): Promise<number> {
  const rows = await db()<{ on_hand: number }[]>`select on_hand from public.sku_stock where sku_id = ${skuId}`;
  return rows[0]?.on_hand ?? 0;
}

/** Fallback when a channel reports the order id differently in returns than in sales: match the line id. */
async function skuForLineId(workspaceId: string, accountId: string, lineId: string): Promise<string | null> {
  const rows = await db()<{ sku_id: string }[]>`
    select sku_id from public.ledger_events
    where workspace_id = ${workspaceId} and source_channel_account_id = ${accountId} and kind = 'sale'
      and metadata->>'external_line_id' = ${lineId}
    order by seq desc limit 1`;
  return rows[0]?.sku_id ?? null;
}

/** How many the sale on this order line took, as Mastore recorded it. */
async function soldOnOrderLine(workspaceId: string, saleKey: string): Promise<number | null> {
  const rows = await db()<{ q: number }[]>`
    select abs(quantity_delta)::int as q from public.ledger_events
    where workspace_id = ${workspaceId} and idempotency_key = ${saleKey} and kind = 'sale' limit 1`;
  return rows[0]?.q ?? null;
}

async function skuForOrderLine(workspaceId: string, saleKey: string): Promise<string | null> {
  const rows = await db()<{ sku_id: string }[]>`
    select sku_id from public.ledger_events where workspace_id = ${workspaceId} and idempotency_key = ${saleKey} limit 1`;
  return rows[0]?.sku_id ?? null;
}

export async function processInbound(
  account: ChannelAccountRow,
  events: readonly NormalisedInbound[],
  source: "webhook" | "poll",
): Promise<InboundSummary> {
  const channel: Channel = account.channel;
  const label = CHANNEL_LABEL[channel];
  const log = withContext({ workspaceId: account.workspace_id, channel, channelAccountId: account.id });
  const summary: InboundSummary = {
    applied: 0,
    duplicates: 0,
    unmatched: 0,
    ignored: 0,
    jobsRequested: 0,
    oversells: 0,
  };
  const jobIds: string[] = [];

  for (const inbound of events) {
    const plan = planInbound({ channel, externalAccountId: account.external_account_id, inbound });
    switch (plan.type) {
      case "ignore":
        summary.ignored++;
        continue;
      case "cancel_requested": {
        // Told once per order line, however many times the poll and the notification repeat it.
        const seen = await db()`
          select 1 from public.activity_log
          where channel_account_id = ${account.id} and context->>'cancel_requested_line' = ${plan.externalLineId}
          limit 1`;
        if (seen.length) {
          summary.duplicates++;
          continue;
        }
        const saleKey = `${channel}:${account.external_account_id}:orderline:${plan.externalOrderId}/${plan.externalLineId}:sale`;
        const skuId = await skuForOrderLine(account.workspace_id, saleKey);
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          ...(skuId ? { skuId } : {}),
          level: "warn",
          message: `${label}: the buyer asked to cancel order ${plan.externalOrderId}${plan.reason ? ` (${plan.reason})` : ""}. Don't post it. ${label} confirms the cancellation shortly, and Mastore then puts the stock back.`,
          context: {
            cancel_requested_order: plan.externalOrderId,
            cancel_requested_line: plan.externalLineId,
          },
        });
        summary.applied++;
        continue;
      }
      case "auth_revoked":
        await setAccountStatus(account.id, "auth_revoked", "channel reported revocation");
        await raiseIncident({
          workspaceId: account.workspace_id,
          kind: "auth_revoked",
          severity: 1,
          channelAccountId: account.id,
        });
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          level: "error",
          message: `${label} revoked access. Reconnect it to resume syncing.`,
        });
        continue;
      case "listing_changed": {
        // The seller changed the listing on the marketplace itself. Follow the marketplace: read the
        // live quantity, and if it disagrees with the ledger, record a manual adjustment sourced from
        // this account so every other channel is updated and this one is not pushed back.
        const listing = await findListingByExternalId(account.id, plan.externalListingId);
        if (!listing) {
          // A listing Mastore has never seen, announced by the channel (eBay ItemListed): import it now.
          const imported = await importOneListing(account, plan.externalListingId);
          if ("added" in imported && imported.added > 0) summary.applied++;
          else summary.ignored++;
          continue;
        }
        let quantity = plan.quantity;
        let status = plan.status;
        if ((quantity === undefined || status === undefined) && listing.managed) {
          const connector = getConnector(channel);
          const fresh = await loadFreshAccount(channel, account.id);
          if (connector?.snapshotListing && fresh.ok) {
            const snap = await connector.snapshotListing(fresh.context, toListingRef(listing));
            if (snap.kind === "ok") {
              if (!plan.detailsOnly) quantity = snap.value.available;
              status = snap.value.status;
              await followListingDetails({
                workspaceId: account.workspace_id,
                accountId: account.id,
                channel,
                listing,
                live: { priceMinor: snap.value.priceMinor, title: snap.value.title },
                source,
              });
            }
          }
        }
        if (status === "ended" && listing.status !== "ended") {
          await recordListingStatus(listing.id, "ended");
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId: listing.sku_id,
            message: `${label}: listing ${listing.title_snapshot ?? plan.externalListingId} was ended on ${label}.`,
          });
        }
        if (quantity !== undefined) {
          await recordRemoteQuantity(listing.id, quantity);
          if (listing.managed && listing.sku_id && status !== "ended") {
            const onHand = await currentOnHand(listing.sku_id);
            // This shop shows the real count less its hold-back; compare like with like.
            const held = bufferFor(channel, account.account_settings.defaults as Record<string, unknown> | undefined);
            const itemType = await itemTypeForSku(listing.sku_id);
            if (quantity !== shownQuantity(onHand, held, itemType)) {
              const result = await applyLedgerEvent({
                workspaceId: account.workspace_id,
                skuId: listing.sku_id,
                kind: "manual_adjust",
                quantityDelta: onHandFromShown(quantity, held, itemType) - onHand,
                idempotencyKey: `${channel}:${account.external_account_id}:listing:${plan.externalListingId}:edit:${inbound.occurredAt}`,
                actor: `system:${channel}_edit`,
                sourceChannelAccountId: account.id,
                occurredAt: inbound.occurredAt,
                metadata: { remote_quantity: quantity, previous_on_hand: onHand, source },
              });
              if (!result.duplicate) {
                summary.applied++;
                jobIds.push(...result.job_ids);
                await logActivity({
                  workspaceId: account.workspace_id,
                  channelAccountId: account.id,
                  skuId: listing.sku_id,
                  message: `${label}: quantity changed on ${label} to ${quantity}. Stock now ${result.on_hand}, ${result.job_ids.length} other channel${result.job_ids.length === 1 ? "" : "s"} updated.`,
                  context: { event_seq: result.event_seq, source },
                });
              }
              continue;
            }
          }
        }
        summary.ignored++;
        continue;
      }
      case "ledger": {
        let skuId: string | null = null;
        if (plan.externalListingId) {
          const listing = await findListingByExternalId(account.id, plan.externalListingId);
          skuId = listing?.sku_id ?? null;
        } else {
          const saleKey = plan.idempotencyKey.replace(/:(cancel|return)$/, ":sale");
          skuId =
            (await skuForOrderLine(account.workspace_id, saleKey)) ??
            (await skuForLineId(account.workspace_id, account.id, plan.externalLineId));
        }
        if (!skuId) {
          summary.unmatched++;
          if (plan.kind === "sale") {
            await raiseIncident({
              workspaceId: account.workspace_id,
              kind: "unmatched_sale",
              severity: 2,
              channelAccountId: account.id,
              details: {
                external_order_id: plan.externalOrderId,
                external_line_id: plan.externalLineId,
                external_listing_id: plan.externalListingId,
                source,
              },
            });
            await logActivity({
              workspaceId: account.workspace_id,
              channelAccountId: account.id,
              level: "warn",
              message: `${label}: a sale came in for listing ${plan.externalListingId ?? "unknown"} that is not linked to a SKU. Stock elsewhere was not changed.`,
              context: { external_order_id: plan.externalOrderId },
            });
          }
          continue;
        }
        if (plan.kind === "return") {
          // A return after dispatch waits for the seller: the item may be damaged.
          const fresh = await createReturnRequest({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId,
            externalOrderId: plan.externalOrderId,
            externalLineId: plan.externalLineId,
            quantity: plan.quantityDelta,
            occurredAt: plan.occurredAt,
            reason: typeof plan.metadata.reason === "string" ? plan.metadata.reason : null,
          });
          if (fresh) {
            summary.applied++;
            await logActivity({
              workspaceId: account.workspace_id,
              channelAccountId: account.id,
              skuId,
              level: "warn",
              message: `${label}: ${plan.quantityDelta} item${plan.quantityDelta === 1 ? "" : "s"} returned on order ${plan.externalOrderId}. Check it and choose whether to put it back on sale (Returns).`,
            });
          } else summary.duplicates++;
          continue;
        }
        let quantityDelta = plan.quantityDelta;
        if (plan.kind === "cancellation" && quantityDelta <= 0) {
          // The channel no longer says how many (Amazon zeroes a cancelled line): put back what was sold.
          const sold = await soldOnOrderLine(account.workspace_id, plan.idempotencyKey.replace(/:cancel$/, ":sale"));
          if (!sold) {
            summary.ignored++;
            continue;
          }
          quantityDelta = sold;
        }
        const result = await applyLedgerEvent({
          workspaceId: account.workspace_id,
          skuId,
          kind: plan.kind,
          quantityDelta,
          idempotencyKey: plan.idempotencyKey,
          actor: `system:${channel}_${source}`,
          sourceChannelAccountId: account.id,
          occurredAt: plan.occurredAt,
          metadata: {
            ...plan.metadata,
            external_order_id: plan.externalOrderId,
            external_line_id: plan.externalLineId,
            source,
          },
        });
        if (result.duplicate) {
          summary.duplicates++;
          continue;
        }
        summary.applied++;
        jobIds.push(...result.job_ids);
        // The shop it happened on gets no update from the ledger. A sale there is already off its count;
        // a cancellation is not always back on it (Etsy leaves it off), so that shop is sent the count.
        const ownJobs: string[] = [];
        if (account.sync_enabled) {
          const held = bufferFor(channel, account.account_settings.defaults as Record<string, unknown> | undefined);
          const shown = shownQuantity(Number(result.on_hand), held, await itemTypeForSku(skuId));
          for (const own of await listingsForSkuOnAccount(account.id, skuId)) {
            if (
              plan.kind === "sale" &&
              (await recordSaleOnOwnShop(own.id, Number(result.event_seq), Number(result.on_hand), shown))
            )
              continue;
            await recordDesiredQuantity(own.id, Number(result.on_hand));
            ownJobs.push(
              await enqueueStockJob({
                workspaceId: account.workspace_id,
                channelAccountId: account.id,
                channelListingId: own.id,
                quantity: Math.max(Number(result.on_hand), 0),
                ledgerSeq: Number(result.event_seq),
                priority: 0,
              }),
            );
          }
          jobIds.push(...ownJobs);
        }
        const queued = result.job_ids.length + ownJobs.length;
        const verb = plan.kind === "sale" ? "sold" : plan.kind === "cancellation" ? "cancelled" : "returned";
        await logActivity({
          workspaceId: account.workspace_id,
          channelAccountId: account.id,
          skuId,
          message: `${label}: ${Math.abs(quantityDelta)} ${verb}, stock now ${result.on_hand}. ${queued} channel update${queued === 1 ? "" : "s"} queued.`,
          context: { event_seq: result.event_seq, external_order_id: plan.externalOrderId, source },
        });
        if (result.incident_id) {
          summary.oversells++;
          await logActivity({
            workspaceId: account.workspace_id,
            channelAccountId: account.id,
            skuId,
            level: "error",
            message: `Oversell: ${label} sold an item that was already out of stock. Check the order and refund if needed.`,
            context: { incident_id: result.incident_id, external_order_id: plan.externalOrderId },
          });
        }
      }
    }
  }
  summary.jobsRequested = (await requestPushesOrRun(jobIds)).sent;
  log.info({ ...summary, source }, "inbound processed");
  return summary;
}
